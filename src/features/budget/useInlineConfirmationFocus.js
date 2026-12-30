import { useCallback, useLayoutEffect, useRef } from "react";

export default function useInlineConfirmationFocus(open, onClose) {
  const triggerRef = useRef(null);
  const cancelRef = useRef(null);
  const returnFocusRef = useRef(null);

  useLayoutEffect(() => {
    if (open) {
      cancelRef.current?.focus();
      return;
    }
    const targetRef = returnFocusRef.current;
    returnFocusRef.current = null;
    targetRef?.current?.focus();
  }, [open]);

  const closeAndFocus = useCallback(
    (targetRef = triggerRef) => {
      returnFocusRef.current = targetRef;
      onClose();
    },
    [onClose]
  );

  const onKeyDown = useCallback(
    (event, targetRef = triggerRef) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus(targetRef);
    },
    [closeAndFocus]
  );

  return { triggerRef, cancelRef, closeAndFocus, onKeyDown };
}
