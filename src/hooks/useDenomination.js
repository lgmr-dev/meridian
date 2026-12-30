import usePersistedState from "./usePersistedState";

export default function useDenomination() {
  const [raw, setRaw] = usePersistedState("meridian:denomination", "USD");
  const value = raw === "EUR" ? "EUR" : "USD";
  return [value, setRaw];
}
