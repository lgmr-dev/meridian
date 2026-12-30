import { T } from "../../i18n";

export function comparisonDisplayName(name) {
  return name === "Equal Weight" ? T.backtest.equalWeightBenchmark : name;
}
