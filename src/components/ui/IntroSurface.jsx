import { C } from "../../theme";
import MethodologyGuide from "../MethodologyGuide";

export default function IntroSurface({ title, titleStyle, sections, children }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 12,
        color: C.muted,
        paddingTop: 8,
        paddingBottom: 40,
      }}
    >
      {title && (
        <div
          style={{
            fontSize: 13,
            letterSpacing: "normal",
            marginBottom: 4,
            ...(titleStyle || {}),
          }}
        >
          {title}
        </div>
      )}
      {sections && <MethodologyGuide sections={sections} />}
      {children}
    </div>
  );
}
