import { readFileSync } from "node:fs";
import path from "node:path";
import { cwd } from "node:process";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseAmex,
  parseBrazilianNumber,
  parseC6,
  parseDKB,
  parseN26,
} from "../features/budget/csvParsers";
import { resolveBudgetFxRate } from "../features/budget/fxRates";
import { computeBudgetYearStats, computeMonthValues } from "../features/budget/useBudgetConfig";

describe("Budget finite-number guards", () => {
  afterEach(() => vi.useRealTimers());

  it("uses Number.isFinite in budget UI numeric guards", () => {
    for (const file of ["BudgetMonthlyView.jsx", "BudgetYearlyTable.jsx", "BudgetContent.jsx"]) {
      const src = readFileSync(path.join(cwd(), "src", "features", "budget", file), "utf8");
      expect(src).not.toMatch(/\bisNaN\s*\(/);
      expect(src).not.toMatch(/(^|[^.])\bisFinite\s*\(/);
      expect(src).toContain("Number.isFinite");
    }
  });

  it("fails affected Budget arithmetic closed when finite inputs overflow", () => {
    const yearData = {
      type: "dynamic",
      groups: [
        {
          id: "group-income",
          name: "Income",
          type: "income",
          categories: [
            {
              id: "category-income",
              name: "Income",
              items: [{ id: "item-salary", name: "Salary" }],
            },
          ],
        },
      ],
      months: {
        1: {
          transactions: [
            {
              id: "tx-extreme",
              date: "2026-01-01",
              amount: 1e308,
              currency: "EUR",
              tag: "Salary",
              tagItemId: "item-salary",
            },
          ],
          manualEntries: { Salary: 1e308 },
          manualEntryItemIds: { Salary: "item-salary" },
        },
      },
    };

    expect(computeMonthValues(yearData.months[1], {}, "EUR", {}, yearData).Salary).toBeNull();
    const stats = computeBudgetYearStats(
      yearData,
      {},
      "EUR",
      {},
      2026,
      new Date("2026-01-15T00:00:00Z")
    );
    expect(stats.totalIncome[0]).toBeNull();
    expect(stats.ytdIncome).toBeNull();
    expect(stats.projectedIncome).toBeNull();
    expect(stats.savingsRateStats).toEqual({ median: null, average: null, count: 0 });
    expect(JSON.stringify(stats)).not.toMatch(/Infinity|NaN/);
  });

  it("rejects an inverse FX quote whose reciprocal is not finite", () => {
    expect(resolveBudgetFxRate({ "EUR/JPY": 1e-320 }, {}, "JPY", "EUR")).toBeNull();
  });

  it("rejects non-finite CSV amounts with parser warnings", () => {
    const dkb = parseDKB(
      [
        "meta",
        "meta",
        "meta",
        "meta",
        '"Buchungsdatum";"Zahlungsempfänger";"Verwendungszweck";"Betrag"',
        '"01.01.24";"Shop";"Bad";"1e309"',
      ].join("\n")
    );
    expect(dkb.transactions).toHaveLength(0);
    expect(dkb.warnings.join(" ")).toMatch(/non-finite/);

    const n26 = parseN26(
      [
        "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
        "2024-01-01,Shop,Bad,Infinity",
      ].join("\n")
    );
    expect(n26.transactions).toHaveLength(0);
    expect(n26.warnings.join(" ")).toMatch(/non-finite/);

    const amex = parseAmex(["Datum,Beschreibung,Betrag", "01/01/2024,Shop,Infinity"].join("\n"));
    expect(amex.transactions).toHaveLength(0);
    expect(amex.warnings.join(" ")).toMatch(/non-finite/);

    const c6 = parseC6(
      [
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "Data Lançamento,Título,Descrição,Entrada,Saída",
        "01/01/2024,Shop,Bad,Infinity,",
      ].join("\n")
    );
    expect(c6.transactions).toHaveLength(0);
    expect(c6.warnings.join(" ")).toMatch(/non-finite/);
  });

  it("rejects syntactically plausible but impossible calendar dates", () => {
    const n26 = parseN26(
      [
        "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
        "2026-02-30,Shop,Bad date,-10",
      ].join("\n")
    );
    const c6 = parseC6(
      ["Data Lançamento,Título,Descrição,Entrada,Saída", "40/13/2026,Shop,Bad date,,10"].join("\n")
    );

    expect(n26.transactions).toEqual([]);
    expect(n26.warnings.join(" ")).toMatch(/invalid calendar date/);
    expect(c6.transactions).toEqual([]);
    expect(c6.warnings.join(" ")).toMatch(/invalid calendar date/);
  });

  it("accounts for structurally truncated rows in every supported parser", () => {
    const dkb = parseDKB(
      [
        "meta",
        "meta",
        "meta",
        "meta",
        '"Buchungsdatum";"Zahlungsempfänger";"Verwendungszweck";"Betrag"',
        '"01.01.26";"Shop";"truncated"',
      ].join("\n")
    );
    const n26 = parseN26(["Booking Date,Partner Name,Amount (EUR)", "2026-01-01,Shop"].join("\n"));
    const amex = parseAmex(["Datum,Beschreibung,Betrag", "01/01/2026,Shop"].join("\n"));
    const c6 = parseC6(
      ["Data Lançamento,Título,Descrição,Entrada,Saída", "01/01/2026,Shop,truncated"].join("\n")
    );

    for (const parsed of [dkb, n26, amex, c6]) {
      expect(parsed.transactions).toEqual([]);
      expect(parsed.warnings).toHaveLength(1);
      expect(parsed.warnings[0]).toMatch(/truncated row/);
    }
  });

  it("parses Brazilian-locale C6 amounts without truncating thousands", () => {
    expect(parseBrazilianNumber("1.234,56")).toBeCloseTo(1234.56);
    expect(parseBrazilianNumber("900.00")).toBeCloseTo(900);

    const c6 = parseC6(
      [
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "Data Lançamento,Título,Descrição,Entrada,Saída",
        '01/01/2024,Employer,Salary,"1.234,56",',
      ].join("\n")
    );
    expect(c6.warnings).toEqual([]);
    expect(c6.transactions).toHaveLength(1);
    expect(c6.transactions[0].amount).toBeCloseTo(1234.56);
  });

  it("finds the C6 header in shorter BOM-prefixed exports", () => {
    const c6 = parseC6(
      [
        "\uFEFFEXTRATO DE CONTA SINTETICA C6 BANK",
        "Agência: 1 / Conta: 000000-0",
        "Extrato gerado em 31/05/2026 - as 08:30:00",
        "Extrato de 01/05/2026 a 31/05/2026",
        "Data Lançamento,Data Contábil,Título,Descrição,Entrada(R$),Saída(R$),Saldo do Dia(R$)",
        "01/05/2026,01/05/2026,PIX RECEBIDO,CLIENTE A,100,,",
        "02/05/2026,02/05/2026,COMPRA CARTAO,LOJA B,,25,75",
        "03/05/2026,03/05/2026,TARIFA,PACOTE SERVICOS,,5,70",
      ].join("\r\n")
    );

    expect(c6.warnings).toEqual([]);
    expect(c6.transactions).toHaveLength(3);
    expect(c6.transactions).toEqual([
      expect.objectContaining({
        date: "2026-05-01",
        amount: 100,
        payee: "PIX RECEBIDO",
        description: "CLIENTE A",
      }),
      expect.objectContaining({
        date: "2026-05-02",
        amount: -25,
        payee: "COMPRA CARTAO",
        description: "LOJA B",
      }),
      expect.objectContaining({
        date: "2026-05-03",
        amount: -5,
        payee: "TARIFA",
        description: "PACOTE SERVICOS",
      }),
    ]);
  });

  it("finds the C6 header in older longer-metadata exports", () => {
    const c6 = parseC6(
      [
        "EXTRATO DE CONTA SINTETICA C6 BANK",
        "Agência: 1 / Conta: 000000-0",
        "Extrato gerado em 31/05/2026 - as 08:30:00",
        "Extrato de 01/05/2026 a 31/05/2026",
        "Filtros: todos",
        "Moeda: BRL",
        "Página: 1",
        "Data Lançamento,Data Contábil,Título,Descrição,Entrada(R$),Saída(R$),Saldo do Dia(R$)",
        '04/05/2026,04/05/2026,TRANSFERENCIA,CLIENTE C,"1.234,56",,',
      ].join("\n")
    );

    expect(c6.transactions).toHaveLength(1);
    expect(c6.transactions[0]).toEqual(
      expect.objectContaining({
        date: "2026-05-04",
        amount: 1234.56,
        payee: "TRANSFERENCIA",
        description: "CLIENTE C",
      })
    );
  });

  it("warns when no C6 header appears", () => {
    const c6 = parseC6(
      Array.from({ length: 21 }, (_, index) => `metadata ${index + 1}`).join("\n")
    );

    expect(c6.transactions).toHaveLength(0);
    expect(c6.warnings).toEqual([
      "Could not find required C6 columns (Data Lançamento, Entrada, Saída)",
    ]);
  });

  it("parses current C6 account exports with variable metadata and dot decimals", () => {
    const c6 = parseC6(
      [
        "\uFEFFEXTRATO DE CONTA SINTETICA C6 BANK",
        "",
        "Agência: 1 / Conta: 000000",
        "Extrato gerado em 31/05/2026 - as 08:30:00",
        "",
        "Extrato de 01/02/2026 a 28/02/2026",
        "",
        "Data Lançamento,Data Contábil,Título,Descrição,Entrada(R$),Saída(R$),Saldo do Dia(R$)",
        "02/02/2026,02/02/2026,Pix enviado para Merchant,SYNTHETIC PIX OUT,0.00,900.00,10000.00",
        '02/02/2026,02/02/2026,Pix recebido c6 de Person,"Devolução sintética de teste ",50.00,0.00,10000.00',
        "28/02/2026,02/03/2026,Pix enviado para Store,SYNTHETIC PIX OUT,0.00,15.00,",
      ].join("\n")
    );

    expect(c6.warnings).toEqual([]);
    expect(c6.transactions).toHaveLength(3);
    expect(c6.transactions[0]).toMatchObject({
      date: "2026-02-02",
      payee: "Pix enviado para Merchant",
      description: "SYNTHETIC PIX OUT",
      amount: -900,
      currency: "BRL",
    });
    expect(c6.transactions[1].amount).toBeCloseTo(50);
    expect(c6.transactions[2].amount).toBeCloseTo(-15);
  });

  it("keeps valid C6 rows while surfacing malformed-row warnings", () => {
    const c6 = parseC6(
      [
        "\uFEFFEXTRATO DE CONTA SINTETICA C6 BANK",
        "Data Lançamento,Data Contábil,Título,Descrição,Entrada(R$),Saída(R$),Saldo do Dia(R$)",
        "02/02/2026,02/02/2026,Pix enviado para Merchant,SYNTHETIC PIX OUT,0.00,900.00,10000.00",
        "03/02/2026,03/02/2026,Bad row,Bad amount,oops,0.00,10000.00",
      ].join("\n")
    );

    expect(c6.transactions).toHaveLength(1);
    expect(c6.transactions[0]).toMatchObject({
      date: "2026-02-02",
      amount: -900,
      currency: "BRL",
    });
    expect(c6.warnings).toHaveLength(1);
    expect(c6.warnings[0]).toMatch(/C6 row 4: invalid non-finite or malformed amount/);
  });

  it("parses C6 exports across months with semicolon delimiter and reordered columns", () => {
    const c6 = parseC6(
      [
        "Saída(R$);Descrição;Data Contábil;Entrada(R$);Data Lançamento;Título",
        "0,00;Salary;05/01/2026;1234,56;05/01/2026;Employer",
        "87,00;Store;15/12/2026;0,00;15/12/2026;Pix enviado para Store",
      ].join("\n")
    );

    expect(c6.warnings).toEqual([]);
    expect(c6.transactions).toHaveLength(2);
    expect(c6.transactions[0]).toMatchObject({
      date: "2026-01-05",
      payee: "Employer",
      description: "Salary",
      amount: 1234.56,
    });
    expect(c6.transactions[1]).toMatchObject({
      date: "2026-12-15",
      payee: "Pix enviado para Store",
      description: "Store",
      amount: -87,
    });
  });

  it("rejects C6 rows with two nonzero directions instead of discarding one amount", () => {
    const c6 = parseC6(
      [
        "Data Lançamento,Título,Descrição,Entrada,Saída",
        "01/01/2026,Ambiguous,Dual positive,100,75",
        "02/01/2026,Ambiguous,Mixed signs,-100,75",
        "03/01/2026,Employer,Salary,100,0",
        "04/01/2026,Store,Purchase,,-75",
      ].join("\n")
    );

    expect(c6.rawRowCount).toBe(4);
    expect(c6.transactions.map((transaction) => transaction.amount)).toEqual([100, -75]);
    expect(c6.warnings).toHaveLength(2);
    expect(c6.warnings[0]).toMatch(/C6 row 2: both inflow and outflow are nonzero/);
    expect(c6.warnings[1]).toMatch(/C6 row 3: both inflow and outflow are nonzero/);
  });

  it("rejects malformed finite numeric prefixes instead of parseFloat truncating", () => {
    const n26 = parseN26(
      [
        "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
        "2024-01-01,Shop,Bad,12abc",
      ].join("\n")
    );
    expect(n26.transactions).toHaveLength(0);
    expect(n26.warnings.join(" ")).toMatch(/malformed/);

    const c6 = parseC6(
      [
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "meta",
        "Data Lançamento,Título,Descrição,Entrada,Saída",
        '01/01/2024,Shop,Bad,"1.234,56abc",',
      ].join("\n")
    );
    expect(c6.transactions).toHaveLength(0);
    expect(c6.warnings.join(" ")).toMatch(/malformed/);
  });

  it("accounts for blank, zero, and signed-zero rows for every supported provider", () => {
    const cases = [
      [
        parseDKB,
        (amount) =>
          [
            "meta",
            "meta",
            "meta",
            "meta",
            '"Buchungsdatum";"Zahlungsempfänger";"Verwendungszweck";"Betrag"',
            `"01.01.26";"Shop";"Neutral";"${amount}"`,
          ].join("\n"),
      ],
      [
        parseN26,
        (amount) =>
          [
            "Booking Date,Partner Name,Payment Reference,Amount (EUR)",
            `2026-01-01,Shop,Neutral,${amount}`,
          ].join("\n"),
      ],
      [
        parseAmex,
        (amount) => ["Datum,Beschreibung,Betrag", `01/01/2026,Shop,${amount}`].join("\n"),
      ],
      [
        parseC6,
        (amount) =>
          [
            "Data Lançamento,Título,Descrição,Entrada,Saída",
            `01/01/2026,Shop,Neutral,${amount},`,
          ].join("\n"),
      ],
    ];

    for (const [parser, fixture] of cases) {
      for (const amount of ["", "0", "-0"]) {
        const result = parser(fixture(amount));
        expect(result.transactions).toEqual([]);
        expect(result.warnings).toHaveLength(1);
        expect(result.warnings[0]).toMatch(amount ? /zero amount/ : /blank amount/);
        expect(result.rawRowCount).toBe(1);
      }
    }
  });

  it("keeps DKB's sliding two-digit-year window correct across century rollover", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2100-01-02T00:00:00Z"));
    const parsed = parseDKB(
      [
        "meta",
        "meta",
        "meta",
        "meta",
        '"Buchungsdatum";"Zahlungsempfänger";"Verwendungszweck";"Betrag"',
        '"01.01.00";"Shop";"Century";"1,00"',
        '"31.12.99";"Shop";"Prior";"1,00"',
      ].join("\n")
    );

    expect(parsed.transactions.map((transaction) => transaction.date)).toEqual([
      "2100-01-01",
      "2099-12-31",
    ]);
  });
});
