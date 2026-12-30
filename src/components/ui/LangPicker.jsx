import { C } from "../../theme";
import { LANG_LIST } from "../../i18n";
import { useI18n } from "../../hooks/useI18n.jsx";
import InlineSelector from "./InlineSelector";

export default function LangPicker() {
  const { lang, setLang } = useI18n();

  const options = LANG_LIST.map((l) => ({ value: l.code, label: l.label }));

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        padding: "0 12px",
        borderLeft: `1px solid ${C.border}`,
      }}
    >
      <InlineSelector value={lang} options={options} onChange={setLang} />
    </div>
  );
}
