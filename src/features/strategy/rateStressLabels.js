import { T } from "../../i18n";

export function rateStressScenarioLabel(label) {
  const labels = {
    base: T.optimize.rateStressBase,
    "+200bps": T.optimize.rateStress200,
    "+400bps": T.optimize.rateStress400,
  };
  return labels[label] ?? label;
}
