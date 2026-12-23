// ENLABS: on a touch screen (a tablet or phone, whatever its width) Enter adds a line instead of sending. A physical
// keyboard on such a device sends with Ctrl/Cmd+Enter.
export function hasCoarsePointer(): boolean {
  return typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
}

export function isTouchSendChord(event: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}): boolean {
  return (
    event.key === "Enter" &&
    Boolean(event.ctrlKey || event.metaKey) &&
    !event.shiftKey &&
    hasCoarsePointer()
  );
}
