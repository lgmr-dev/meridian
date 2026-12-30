import { C } from "../../theme";
import { formatNumber, formatPlainNumber } from "../../utils/localeNumber";
import { T } from "../../i18n";

function countLabel(value) {
  return formatNumber(Number(value));
}

export function simulationMetaPills({ denomination, nSimulations, elapsedSeconds }) {
  const currency = denomination === "EUR" ? "EUR" : "USD";
  const inflationBasis =
    currency === "EUR" ? T.retirement.inflation.euroAreaHicp : T.retirement.inflation.usCpi;
  const pills = [
    {
      color: C.accent2,
      label: currency,
      title: T.common.denomination,
    },
  ];
  if (Number.isInteger(nSimulations) && nSimulations > 0) {
    pills.push({
      color: C.success,
      label: `${countLabel(nSimulations)} ${T.common.sims}`,
    });
  }
  if (Number.isFinite(elapsedSeconds)) {
    pills.push({ color: C.textDim, label: `${formatPlainNumber(elapsedSeconds)}s` });
  }
  pills.push({ color: C.textDim, label: inflationBasis });
  return pills;
}
