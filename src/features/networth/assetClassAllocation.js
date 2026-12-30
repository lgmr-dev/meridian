import {
  accountSourceMode,
  aggregateAccount,
  aggregateHoldings,
  assetClassKey,
  cashAggregate,
  combineAggregates,
  convertAmount,
  hasAccountCashSource,
  isSpecifiedHolding,
  trustedFxRatesForSnapshot,
} from "./aggregateHoldings";
import { getCategoryMetadataValue } from "./hierarchyIdentity";
import { finiteAdd, finiteMultiply, finiteSum } from "../../utils/finiteMath";
import { createSafeRecord, ensureRecordValue, getRecordValue, setRecordValue } from "./safeRecord";

const EPSILON = 1e-12;
const CLASS_IDENTITY_PREFIX = "asset-class-v2:";

function classIdentity(kind, name = "") {
  return `${CLASS_IDENTITY_PREFIX}${JSON.stringify([String(kind), String(name)])}`;
}

export const UNCATEGORIZED_CLASS_IDENTITY = classIdentity("system", "uncategorized");
const CASH_CLASS_IDENTITY = classIdentity("system", "cash");

function userClassIdentity(name) {
  return classIdentity("user", name);
}

export function assetClassColorIndex(name) {
  const key = assetClassKey(name || "");
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return hash;
}

function ensureCurrencyTotals(target, currencies) {
  for (const cur of currencies || []) {
    if (target[cur] === undefined) target[cur] = 0;
  }
  return target;
}

function addCurrencyValue(target, currency, value) {
  if (target[currency] === null) return;
  const resolved = finiteValue(value);
  target[currency] =
    resolved === null ? null : finiteAdd(finiteValue(target[currency] ?? 0), resolved);
}

function finiteValue(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sortedClassEntries(classData) {
  return Object.entries(classData || {}).sort(([, a], [, b]) => {
    if (a.kind === "uncategorized") return 1;
    if (b.kind === "uncategorized") return -1;
    return a.name.localeCompare(b.name);
  });
}

export function buildAssetClassBreakdownData({
  snap,
  currencies = [],
  categoryAssetClasses,
  baseCurrency,
  labels = {},
}) {
  if (!snap?.accounts) return {};

  const primaryCur = currencies[0] || baseCurrency || "EUR";
  const baseCur = baseCurrency || primaryCur;
  const snapFx = trustedFxRatesForSnapshot(snap);
  const catAC = categoryAssetClasses || snap.categoryAssetClasses || {};
  const uncatLabel = labels.uncategorized || "Uncategorized";
  const cashClassName = labels.cash || "Cash";
  const classes = createSafeRecord();

  const fxConvert = (val, from, to) => {
    const converted = convertAmount(val, from, to, snapFx);
    return converted.ok ? converted.value : null;
  };

  const ensureClass = (identity, name, kind = "user") => {
    if (!getRecordValue(classes, identity, null)) {
      const created = setRecordValue(classes, identity, {
        identity,
        name,
        kind,
        total: {},
        aggregate: null,
        groups: [],
        uncatAccounts: [],
      });
      ensureCurrencyTotals(created.total, currencies);
    }
  };

  const ensureGroup = (classIdentityKey, person) => {
    let grp = classes[classIdentityKey].groups.find((g) => g.group === person);
    if (!grp) {
      grp = {
        group: person,
        tags: getRecordValue(snap.groupTags, person, []),
        groupTotal: {},
        aggregate: null,
        categories: [],
      };
      ensureCurrencyTotals(grp.groupTotal, currencies);
      classes[classIdentityKey].groups.push(grp);
    }
    return grp;
  };

  const ensureCategory = (classIdentityKey, person, catName) => {
    const grp = ensureGroup(classIdentityKey, person);
    let cat = grp.categories.find((c) => c.name === catName);
    if (!cat) {
      cat = {
        name: catName,
        tags: getCategoryMetadataValue(snap.categoryTags, person, catName, []),
        total: {},
        aggregate: null,
        accounts: [],
      };
      ensureCurrencyTotals(cat.total, currencies);
      grp.categories.push(cat);
    }
    return cat;
  };

  for (const acct of snap.accounts) {
    const base = acct.baseCurrency || "EUR";
    const person = acct.person;
    const category = acct.category;
    const hasHoldings = (acct?.assetClasses || []).some((cls) =>
      (cls.holdings || []).some(isSpecifiedHolding)
    );
    const hasCashSource = hasAccountCashSource(acct);
    const cashVal = finiteValue(acct?.cash);
    const usesStructuredSource = accountSourceMode(acct) === "structured";
    const usesCashSource = usesStructuredSource && hasCashSource;

    const addCashClass = () => {
      const cashCur = acct.cashCurrency || base;
      ensureClass(CASH_CLASS_IDENTITY, cashClassName, "cash");
      const cashCat = ensureCategory(CASH_CLASS_IDENTITY, person, category);
      const cashGrp = classes[CASH_CLASS_IDENTITY].groups.find((g) => g.group === person);
      const cashTotals = {};
      for (const cur of currencies) {
        const converted = cashVal === null ? null : fxConvert(cashVal, cashCur, cur);
        cashTotals[cur] = converted;
        addCurrencyValue(classes[CASH_CLASS_IDENTITY].total, cur, converted);
        addCurrencyValue(cashGrp.groupTotal, cur, converted);
        addCurrencyValue(cashCat.total, cur, converted);
      }
      cashCat.accounts.push({
        id: acct.id,
        name: acct.name,
        person,
        category,
        totals: cashTotals,
        aggregate: cashAggregate(cashVal, cashCur, baseCur, snapFx),
        assetClass: cashClassName,
        tags: acct.tags || [],
      });
    };

    if (usesStructuredSource && hasHoldings) {
      for (const cls of acct.assetClasses || []) {
        const identity = userClassIdentity(cls.name);
        ensureClass(identity, cls.name);
        const cat = ensureCategory(identity, person, category);
        const grp = classes[identity].groups.find((g) => g.group === person);
        const acctTotals = {};
        const aggregate = aggregateHoldings(
          (cls.holdings || []).filter(isSpecifiedHolding),
          baseCur,
          snapFx,
          { assetClassName: cls.name }
        );
        ensureCurrencyTotals(acctTotals, currencies);

        for (const h of cls.holdings || []) {
          if (!isSpecifiedHolding(h)) continue;
          const hCur = h.currency || base;
          const val = finiteValue(h.currentValue);
          for (const cur of currencies) {
            const converted = val === null ? null : fxConvert(val, hCur, cur);
            addCurrencyValue(classes[identity].total, cur, converted);
            addCurrencyValue(grp.groupTotal, cur, converted);
            addCurrencyValue(cat.total, cur, converted);
            addCurrencyValue(acctTotals, cur, converted);
          }
        }

        cat.accounts.push({
          id: acct.id,
          name: acct.name,
          person,
          category,
          totals: acctTotals,
          aggregate,
          assetClass: cls.name,
          tags: acct.tags || [],
        });
      }

      if (usesCashSource) addCashClass();
    } else if (usesCashSource) {
      addCashClass();
    } else {
      const resolved = acct.assetClass || getCategoryMetadataValue(catAC, person, category, null);
      const identity = resolved ? userClassIdentity(resolved) : UNCATEGORIZED_CLASS_IDENTITY;
      const displayName = resolved || uncatLabel;
      ensureClass(identity, displayName, resolved ? "user" : "uncategorized");
      const cat = ensureCategory(identity, person, category);
      const grp = classes[identity].groups.find((g) => g.group === person);
      const acctTotals = {};
      for (const cur of currencies) {
        const val = finiteValue(acct[cur]);
        acctTotals[cur] = val;
        addCurrencyValue(classes[identity].total, cur, val);
        addCurrencyValue(grp.groupTotal, cur, val);
        addCurrencyValue(cat.total, cur, val);
      }
      cat.accounts.push({
        id: acct.id,
        name: acct.name,
        person,
        category,
        totals: acctTotals,
        aggregate: aggregateAccount(acct, baseCur, snapFx),
        assetClass: displayName,
        tags: acct.tags || [],
      });
      if (!resolved) {
        classes[identity].uncatAccounts.push(`${person} \u203A ${category} \u203A ${acct.name}`);
      }
    }
  }

  for (const data of Object.values(classes)) {
    for (const grp of data.groups) {
      for (const cat of grp.categories) {
        cat.aggregate = combineAggregates(cat.accounts.map((acct) => acct.aggregate));
      }
      grp.aggregate = combineAggregates(grp.categories.map((cat) => cat.aggregate));
    }
    data.aggregate = combineAggregates(data.groups.map((grp) => grp.aggregate));
  }

  return classes;
}

export function assetClassEntries(classData, uncatLabel = "Uncategorized") {
  void uncatLabel;
  return sortedClassEntries(classData);
}

function splitOwnershipTargets(snap, groupName, groupTagWeights) {
  const tags = getRecordValue(snap?.groupTags, groupName, []);
  const weights = snap?.groupTagWeights || groupTagWeights || {};
  const groupWeights = getRecordValue(weights, groupName, {});
  const ownership = [];

  for (const tag of tags) {
    const weight = getRecordValue(groupWeights, tag, undefined);
    if (weight !== undefined && weight < 1) ownership.push({ owner: tag, weight: Number(weight) });
  }

  if (ownership.length === 0) return [{ owner: groupName, weight: 1, residual: false }];

  const assigned = ownership.reduce((sum, entry) => sum + entry.weight, 0);
  const residual = 1 - assigned;
  if (Math.abs(residual) > EPSILON) {
    ownership.push({ owner: null, weight: residual, residual: true });
  }
  return ownership;
}

function addRawClassValue(map, owner, className, value, fxMissing) {
  const ownerClasses = ensureRecordValue(map, owner);
  let classValue = getRecordValue(ownerClasses, className, null);
  if (!classValue) {
    classValue = setRecordValue(ownerClasses, className, {
      name: className,
      value: 0,
      fxMissing: false,
    });
  }
  const current = classValue.value;
  const resolved = finiteValue(value);
  classValue.value = current === null || resolved === null ? null : finiteAdd(current, resolved);
  classValue.fxMissing = classValue.fxMissing || fxMissing;
}

function allocationFromRows(rows, netTotal) {
  const validRows = [];
  const negativeRows = [];
  const invalidRows = [];
  const fxMissingRows = [];

  for (const row of rows || []) {
    const value = finiteValue(row.value);
    const normalized = { ...row, value };
    if (row.fxMissing) fxMissingRows.push(normalized);
    if (value === null) {
      invalidRows.push(normalized);
    } else if (value < 0) {
      negativeRows.push(normalized);
    } else if (value > 0) {
      validRows.push(normalized);
    }
  }

  const chartedTotal = finiteSum(validRows.map((row) => row.value));
  const slices = validRows
    .map((row) => ({
      ...row,
      pct: chartedTotal > 0 ? row.value / chartedTotal : null,
      colorIndex: assetClassColorIndex(row.name),
    }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));

  return {
    slices,
    chartedTotal,
    netTotal: finiteValue(netTotal),
    negativeTotal: finiteSum(negativeRows.map((row) => row.value)),
    negativeRows,
    invalidRows,
    fxMissingRows,
  };
}

export function buildAssetClassAllocation({ classData, entries, snap, currency, groupTagWeights }) {
  const resolvedEntries = entries || sortedClassEntries(classData || {});
  const globalRows = resolvedEntries.map(([identity, data]) => ({
    identity,
    name: data.name,
    kind: data.kind,
    value: finiteValue(data.total?.[currency]),
    fxMissing: !!data.aggregate?.fxMissing,
  }));

  const classOrder = resolvedEntries.map(([identity]) => identity);
  const rankByIdentity = new Map(classOrder.map((identity, i) => [identity, i]));
  const colorCount = classOrder.length;
  const reindex = (alloc) => ({
    ...alloc,
    colorCount,
    slices: alloc.slices.map((s) => ({
      ...s,
      colorIndex: rankByIdentity.has(s.identity) ? rankByIdentity.get(s.identity) : colorCount,
    })),
  });

  const ownerRawByClass = createSafeRecord();
  const unassignedRawByClass = createSafeRecord();

  for (const [identity, data] of resolvedEntries) {
    for (const grp of data.groups || []) {
      const value = finiteValue(grp.groupTotal?.[currency]);
      for (const target of splitOwnershipTargets(snap, grp.group, groupTagWeights)) {
        const rawMap = target.residual ? unassignedRawByClass : ownerRawByClass;
        const ownerKey = target.residual ? "residual" : target.owner;
        addRawClassValue(
          rawMap,
          ownerKey,
          identity,
          value === null ? null : finiteMultiply(value, target.weight),
          !!grp.aggregate?.fxMissing
        );
        const destination = getRecordValue(rawMap, ownerKey, {});
        const row = getRecordValue(destination, identity, null);
        if (row) {
          row.identity = identity;
          row.name = data.name;
          row.kind = data.kind;
        }
      }
    }
  }

  const global = reindex(allocationFromRows(globalRows, snap?.totals?.[currency]));
  const owners = Object.entries(ownerRawByClass)
    .map(([owner, byClass]) => {
      const rows = Object.values(byClass);
      const netTotal = rows.some((row) => finiteValue(row.value) === null)
        ? null
        : finiteSum(rows.map((row) => finiteValue(row.value)));
      return { owner, ...reindex(allocationFromRows(rows, netTotal)), rawRows: rows };
    })
    .filter((ownerData) => ownerData.slices.length > 0 || ownerData.netTotal !== 0)
    .sort((a, b) => a.owner.localeCompare(b.owner));

  const unassignedRows = Object.values(getRecordValue(unassignedRawByClass, "residual", {}));
  const unassignedNetTotal = unassignedRows.some((row) => finiteValue(row.value) === null)
    ? null
    : finiteSum(unassignedRows.map((row) => finiteValue(row.value)));
  const unassigned = reindex(allocationFromRows(unassignedRows, unassignedNetTotal));

  return {
    global,
    owners,
    unassigned,
    globalRawRows: globalRows,
    ownerRawByClass,
    colorCount,
  };
}
