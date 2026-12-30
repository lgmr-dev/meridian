import { C, sans } from "../../theme";
import InfoTip from "./InfoTip";

export default function Label({ children, info, htmlFor }) {
  const textStyle = {
    minWidth: 0,
    overflowWrap: "break-word",
  };

  return (
    <span
      style={{
        display: "flex",
        alignItems: "center",
        fontSize: 14,
        letterSpacing: "normal",
        color: C.textDim,
        marginBottom: 4,
        ...sans,
        fontWeight: 510,
        minWidth: 0,
      }}
    >
      {htmlFor ? (
        <label htmlFor={htmlFor} style={textStyle}>
          {children}
        </label>
      ) : (
        <span style={textStyle}>{children}</span>
      )}
      {info && <InfoTip text={info} />}
    </span>
  );
}
