import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

const FormValidityContext = createContext(null);

export function FormValidityProvider({ children }) {
  const [invalidFieldIds, setInvalidFieldIds] = useState(() => new Set());

  const reportFieldValidity = useCallback((fieldId, valid) => {
    setInvalidFieldIds((current) => {
      const currentlyInvalid = current.has(fieldId);
      if ((valid && !currentlyInvalid) || (!valid && currentlyInvalid)) return current;
      const next = new Set(current);
      if (valid) next.delete(fieldId);
      else next.add(fieldId);
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({
      isValid: invalidFieldIds.size === 0,
      reportFieldValidity,
    }),
    [invalidFieldIds.size, reportFieldValidity]
  );

  return <FormValidityContext.Provider value={value}>{children}</FormValidityContext.Provider>;
}

export function useFormValidity() {
  return useContext(FormValidityContext) || { isValid: true, reportFieldValidity: null };
}

export function useReportFieldValidity(valid) {
  const { reportFieldValidity } = useFormValidity();
  const fieldId = useId();

  useLayoutEffect(() => {
    reportFieldValidity?.(fieldId, valid);
  }, [fieldId, reportFieldValidity, valid]);

  useLayoutEffect(
    () => () => {
      reportFieldValidity?.(fieldId, true);
    },
    [fieldId, reportFieldValidity]
  );
}
