import { describe, expect, it } from "vitest";
import parseIBKRStatement from "../features/networth/ibkr/parseStatement";
import { NETWORTH_MAX_HOLDINGS_PER_ACCOUNT } from "../features/networth/limits";

const header =
  "Open Positions,Header,Asset Category,Currency,Symbol,Quantity,Mult,Cost Price,Cost Basis,Close Price,Value,Unrealized P/L";

function statement(rows = [], extraRows = []) {
  return [
    'Statement,Data,Period,"May 13, 2026"',
    "Account Information,Data,Account,U9000017",
    "Account Information,Data,Base Currency,EUR",
    header,
    ...rows,
    ...extraRows,
  ].join("\n");
}

describe("parseIBKRStatement", () => {
  it("parses a single Open Positions row", () => {
    const parsed = parseIBKRStatement(
      statement(["Open Positions,Data,Stocks,USD,AAPL,10,1,100,1000,120,1200,200"])
    );

    expect(parsed.positions).toEqual([
      {
        ticker: "AAPL",
        currency: "USD",
        qty: 10,
        costBasis: 1000,
        currentValue: 1200,
        assetCategory: "Stocks",
      },
    ]);
  });

  it("parses multiple EUR and USD positions", () => {
    const parsed = parseIBKRStatement(
      statement([
        "Open Positions,Data,Stocks,EUR,VUSA,100,1,50,5000,60,6000,1000",
        "Open Positions,Data,Stocks,USD,NVDA,10,1,100,1000,120,1200,200",
      ])
    );

    expect(parsed.positions.map((p) => `${p.ticker}/${p.currency}`)).toEqual([
      "VUSA/EUR",
      "NVDA/USD",
    ]);
  });

  it("preserves signs for a short position", () => {
    const parsed = parseIBKRStatement(
      statement(["Open Positions,Data,Stocks,USD,MSFT,-10,1,300,-3000,310,-3100,-100"])
    );

    expect(parsed.positions[0]).toMatchObject({
      ticker: "MSFT",
      qty: -10,
      costBasis: -3000,
      currentValue: -3100,
    });
  });

  it("parses fractional quantity as a float", () => {
    const parsed = parseIBKRStatement(
      statement(["Open Positions,Data,Stocks,USD,EXR,2.5,1,100,250,120,300,50"])
    );

    expect(parsed.positions[0].qty).toBeCloseTo(2.5);
  });

  it("skips Total and SubTotal rows", () => {
    const parsed = parseIBKRStatement(
      statement([
        "Open Positions,Data,Stocks,USD,AAPL,10,1,100,1000,120,1200,200",
        "Open Positions,Total,Stocks,USD,,10,,,1000,,1200,200",
        "Open Positions,SubTotal,Stocks,USD,,10,,,1000,,1200,200",
        "Open Positions,Subtotal,Stocks,USD,,10,,,1000,,1200,200",
      ])
    );

    expect(parsed.positions).toHaveLength(1);
    expect(parsed.positions[0].ticker).toBe("AAPL");
  });

  it('parses quoted Period date "May 13, 2026" to ISO', () => {
    const parsed = parseIBKRStatement(statement([]));

    expect(parsed.statementDate).toBe("2026-05-13");
    expect(parsed.statementPeriodStart).toBe("2026-05-13");
    expect(parsed.statementPeriodEnd).toBe("2026-05-13");
  });

  it("binds natural-language period statements to their closing date", () => {
    const parsed = parseIBKRStatement(
      statement([]).replace("May 13, 2026", "May 1, 2026 - May 31, 2026")
    );

    expect(parsed.statementPeriodStart).toBe("2026-05-01");
    expect(parsed.statementPeriodEnd).toBe("2026-05-31");
    expect(parsed.statementDate).toBe("2026-05-31");
  });

  it("binds ISO period statements to their closing date", () => {
    const parsed = parseIBKRStatement(
      statement([]).replace("May 13, 2026", "2026-05-01 - 2026-05-31")
    );

    expect(parsed.statementDate).toBe("2026-05-31");
  });

  it("rejects a reversed statement period", () => {
    expect(() =>
      parseIBKRStatement(statement([]).replace("May 13, 2026", "2026-05-31 - 2026-05-01"))
    ).toThrow("Not an IBKR activity statement");
  });

  it("rejects a statement whose monetary unit is not declared", () => {
    const csv = [
      'Statement,Data,Period,"May 13, 2026"',
      "Account Information,Data,Account,U9000017",
      header,
      "Net Asset Value,Header,Asset Class,Prior Total,Current Long,Current Short,Current Total,Change",
      "Net Asset Value,Data,Cash,100,100,0,100,0",
      "Net Asset Value,Data,Total,100,100,0,100,0",
    ].join("\n");

    expect(() => parseIBKRStatement(csv)).toThrow(
      "IBKR statement base currency is missing or invalid"
    );
  });

  it("handles a BOM on the first line", () => {
    const parsed = parseIBKRStatement(`\ufeff${statement([])}`);

    expect(parsed.statementDate).toBe("2026-05-13");
  });

  it("returns empty positions and a warning when Open Positions is missing", () => {
    const parsed = parseIBKRStatement(
      [
        "Statement,Data,Period,2026-05-13",
        "Account Information,Data,Account,U9000017",
        "Account Information,Data,Base Currency,EUR",
      ].join("\n")
    );

    expect(parsed.positions).toEqual([]);
    expect(parsed.warnings).toContain("Open Positions section missing");
  });

  it('throws Error("Not an IBKR activity statement") for non-IBKR input', () => {
    expect(() => parseIBKRStatement("Symbol,Quantity\nAAPL,1")).toThrow(
      "Not an IBKR activity statement"
    );
  });

  it("captures NAV current total, accruals, and expected non-accrual total", () => {
    const parsed = parseIBKRStatement(
      statement(
        ["Open Positions,Data,Stocks,USD,AAPL,10,1,100,1000,120,850,200"],
        [
          "Net Asset Value,Header,Asset Class,Prior Total,Current Long,Current Short,Current Total,Change",
          "Net Asset Value,Data,Cash ,100,100,0,100,0",
          "Net Asset Value,Data,Stock,800,850,0,850,50",
          "Net Asset Value,Data,Dividend Accruals,0,50,0,50,50",
          "Net Asset Value,Data,Total,900,1000,0,1000,100",
        ]
      )
    );

    expect(parsed.cashBase).toBeCloseTo(100);
    expect(parsed.nav.currentTotal).toBeCloseTo(1000);
    expect(parsed.nav.accrualsTotal).toBeCloseTo(50);
    expect(parsed.nav.expected).toBeCloseTo(950);
    expect(parsed.nav.rows).toEqual([
      { assetClass: "Cash", currentTotal: 100 },
      { assetClass: "Stock", currentTotal: 850 },
      { assetClass: "Dividend Accruals", currentTotal: 50 },
    ]);
  });

  it("returns cashBase = null when Net Asset Value section is absent", () => {
    const parsed = parseIBKRStatement(statement([]));
    expect(parsed.cashBase).toBeNull();
    expect(parsed.nav).toEqual({
      currentTotal: null,
      accrualsTotal: 0,
      expected: null,
      rows: [],
    });
  });

  it("silently ignores Forex Balances even when present (no warnings about non-finite values)", () => {
    const parsed = parseIBKRStatement(
      statement(
        [],
        [
          "Forex Balances,Header,Asset Category,Currency,Description,Quantity,Cost Price,Cost Basis in EUR,Close Price,Value in EUR,Unrealized P/L in EUR,Code",
          "Forex Balances,Data,Forex,EUR,EUR,50,0,-50,1,50,0,",
          "Forex Balances,Data,Forex,EUR,USD,200,0.9,-180,0.95,190,10,",
        ]
      )
    );
    expect(parsed.warnings).toEqual([]);
  });

  it("parses quoted thousands separators in numeric fields", () => {
    const parsed = parseIBKRStatement(
      statement(['Open Positions,Data,Stocks,USD,AAPL,"1,234.56",1,1,"1,000.50",1,"2,500.75",10'])
    );

    expect(parsed.positions[0].qty).toBeCloseTo(1234.56);
    expect(parsed.positions[0].costBasis).toBeCloseTo(1000.5);
    expect(parsed.positions[0].currentValue).toBeCloseTo(2500.75);
  });

  it("skips a position row when Cost Basis is non-finite (N/A)", () => {
    const parsed = parseIBKRStatement(
      statement([
        "Open Positions,Data,Stocks,USD,BADCB,10,1,-,N/A,-,100,0",
        "Open Positions,Data,Stocks,USD,GOODROW,5,1,10,50,10,55,5",
      ])
    );
    expect(parsed.positions).toHaveLength(1);
    expect(parsed.positions[0].ticker).toBe("GOODROW");
    const warnings = parsed.warnings.join(" ");
    expect(warnings).toMatch(/Cost Basis/);
    expect(warnings).toMatch(/BADCB/);
  });

  it("skips a position row when Value is non-finite", () => {
    const parsed = parseIBKRStatement(
      statement(["Open Positions,Data,Stocks,USD,BADVAL,10,1,10,100,-,--,0"])
    );
    expect(parsed.positions).toHaveLength(0);
    const warnings = parsed.warnings.join(" ");
    expect(warnings).toMatch(/Value/);
    expect(warnings).toMatch(/BADVAL/);
  });

  it("skips a position row when Cost Basis is blank", () => {
    const parsed = parseIBKRStatement(
      statement(["Open Positions,Data,Stocks,USD,BLANKCB,10,1,10,,10,100,0"])
    );
    expect(parsed.positions).toHaveLength(0);
  });

  it.each(["", "   "])("rejects a position whose symbol is %j at the parse boundary", (symbol) => {
    expect(() =>
      parseIBKRStatement(
        statement([`Open Positions,Data,Stocks,USD,${symbol},10,1,10,100,10,100,0`])
      )
    ).toThrow(/symbol is missing/i);
  });

  it("accepts the canonical position limit and rejects limit plus one before preview", () => {
    const row = (index) => `Open Positions,Data,Stocks,USD,SYNTH${index},1,1,1,1,1,1,0`;
    const atLimit = Array.from({ length: NETWORTH_MAX_HOLDINGS_PER_ACCOUNT }, (_, index) =>
      row(index)
    );
    expect(parseIBKRStatement(statement(atLimit)).positions).toHaveLength(
      NETWORTH_MAX_HOLDINGS_PER_ACCOUNT
    );
    expect(() =>
      parseIBKRStatement(statement([...atLimit, row(NETWORTH_MAX_HOLDINGS_PER_ACCOUNT)]))
    ).toThrow(/position limit/i);
  }, 30000);

  it("rejects repeated normalized statement identities before preview", () => {
    expect(() =>
      parseIBKRStatement(
        statement([
          "Open Positions,Data,Stocks,eur,dup,1,1,10,10,10,10,0",
          "Open Positions,Data,Stocks,EUR,DUP,2,1,10,20,10,20,0",
        ])
      )
    ).toThrow(/duplicate position identity/i);
  });

  it.each([
    ["account", "Account Information,Data,Account,U9000099"],
    ["base currency", "Account Information,Data,Base Currency,USD"],
    ["statement period", 'Statement,Data,Period,"May 14, 2026"'],
  ])("rejects conflicting %s declarations before preview", (_dimension, declaration) => {
    expect(() => parseIBKRStatement(statement([], [declaration]))).toThrow(
      /statement identity declarations conflict/i
    );
  });

  it("accepts exact repeated statement identity declarations", () => {
    const parsed = parseIBKRStatement(
      statement(
        [],
        [
          'Statement,Data,Period,"May 13, 2026"',
          "Account Information,Data,Account,U9000017",
          "Account Information,Data,Base Currency,EUR",
        ]
      )
    );

    expect(parsed).toMatchObject({
      accountId: "U9000017",
      baseCurrency: "EUR",
      statementDate: "2026-05-13",
    });
  });

  it.each([["after financial sections", `${statement([])}\nOther,Data,"unterminated`]])(
    "rejects an unterminated quoted field %s",
    (_position, csv) => {
      expect(() => parseIBKRStatement(csv)).toThrow(/unterminated quoted field/i);
    }
  );

  it.each([
    [
      "financial scalar",
      statement(['Open Positions,Data,Stocks,EUR,LOSS,2,1,61.5,1"2"3,61.5,123,0']),
    ],
    ["ignored section", `${statement([])}\nOther,Data,ig"nor"ed`],
  ])("rejects a quote inside an unquoted %s cell", (_cell, csv) => {
    expect(() => parseIBKRStatement(csv)).toThrow(/invalid quote placement/i);
  });

  it("rejects characters after a closing quote", () => {
    expect(() =>
      parseIBKRStatement(
        statement(['Open Positions,Data,Stocks,EUR,LOSS,2,1,61.5,"12"3,61.5,123,0'])
      )
    ).toThrow(/invalid quote placement/i);
  });

  it("preserves valid multiline and escaped quoted fields", () => {
    const parsed = parseIBKRStatement(
      `${statement([
        'Open Positions,Data,Stocks,USD,"BRK ""B""",1,1,100,100,110,110,10',
      ])}\nOther,Data,"line one\nline two"`
    );

    expect(parsed.positions[0].ticker).toBe('BRK "B"');
  });

  it("preserves quoted commas and CRLF records", () => {
    const parsed = parseIBKRStatement(
      statement(['Open Positions,Data,Stocks,USD,"BRK, B",1,1,100,100,110,110,10']).replaceAll(
        "\n",
        "\r\n"
      )
    );

    expect(parsed.positions[0].ticker).toBe("BRK, B");
  });
});
