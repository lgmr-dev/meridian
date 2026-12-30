import { C } from "../../theme";
import { CURRENCIES } from "../../i18n";
import { useI18n } from "../../hooks/useI18n.jsx";
import InlineSelector from "./InlineSelector";

export default function CurrencyPicker() {
  const { currency, setCurrency } = useI18n();

  const options = CURRENCIES.map((c) => ({ value: c.code, label: c.label, symbol: c.symbol }));

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        padding: "0 12px",
        borderLeft: `1px solid ${C.border}`,
      }}
    >
      <InlineSelector
        value={currency}
        options={options}
        onChange={setCurrency}
        renderSelected={(opt) => opt?.symbol || currency}
      />
    </div>
  );
}
