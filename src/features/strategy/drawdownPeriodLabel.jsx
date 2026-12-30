export const drawdownPeriodLabel = (start, end) =>
  start && end ? (
    <span style={{ whiteSpace: "nowrap", fontSize: 10 }}>{`${start} → ${end}`}</span>
  ) : undefined;
