export function holdingsFixture() {
  return {
    schemaVersion: 1,
    baseCurrency: "EUR",
    displayCurrencies: ["EUR", "USD"],
    availableTags: ["Demo"],
    availableAssetClasses: ["Cash equivalents"],
    groupTagWeights: {},
    snapshots: [
      {
        id: "layout-snapshot",
        date: "2026-01-31",
        label: "31/01/2026",
        cashflows: [],
        fxRates: { "EUR/USD": { rate: 1.2, date: "2026-01-30", requestedDate: "2026-01-31" } },
        accounts: [
          {
            id: "cash-only",
            name: "Synthetic cash account",
            person: "Demo owner",
            category: "Savings",
            mode: "structured",
            baseCurrency: "EUR",
            cash: 2400,
            cashKnown: true,
            cashCurrency: "EUR",
            assetClass: "Cash equivalents",
            tags: [],
            assetClasses: [
              { id: "empty-class", name: "Cash equivalents", target: 0, holdings: [] },
            ],
          },
          {
            id: "mixed",
            name: "Synthetic mixed account",
            person: "Demo owner",
            category: "Savings",
            mode: "structured",
            baseCurrency: "EUR",
            cash: 3000,
            cashKnown: true,
            cashCurrency: "USD",
            tags: ["Demo"],
            assetClasses: [
              {
                id: "deposit-class",
                name: "Cash equivalents",
                target: 100,
                holdings: [
                  {
                    id: "deposit",
                    ticker: "DEPOSIT",
                    currency: "USD",
                    qty: 6,
                    costBasis: 10000,
                    currentValue: 12000,
                    target: 100,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

export function multiClassHoldingsFixture() {
  const config = holdingsFixture();
  config.availableAssetClasses = ["Reserve", "Equities", "Unassigned"];
  config.snapshots[0].accounts[1].assetClasses = [
    {
      id: "reserve-class",
      name: "Reserve",
      target: 40,
      holdings: [
        {
          id: "reserve",
          ticker: "RESERVE",
          currency: "EUR",
          qty: 10,
          costBasis: 2400,
          currentValue: 3600,
          target: 100,
        },
      ],
    },
    {
      id: "equity-class",
      name: "Equities",
      target: 60,
      holdings: [
        {
          id: "equity-z",
          ticker: "ZETA",
          currency: "USD",
          qty: 123.456,
          costBasis: 1234567.89,
          currentValue: 2469135.78,
          target: 50,
        },
        {
          id: "equity-a",
          ticker: "ALPHA LONG SYNTHETIC HOLDING NAME",
          currency: "USD",
          qty: -2,
          costBasis: -2456.78,
          currentValue: -3579.12,
          target: 50,
        },
      ],
    },
    { id: "unassigned-class", name: "Unassigned", target: 0, holdings: [] },
  ];
  return config;
}
