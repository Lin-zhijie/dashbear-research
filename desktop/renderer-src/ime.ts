/** Chromium can report keyCode 229 on the final keystroke after compositionend. */
type CompositionKey = Pick<KeyboardEvent, "isComposing" | "keyCode">;
export function isImeKey(event: CompositionKey | { nativeEvent: CompositionKey }): boolean {
  const key = "nativeEvent" in event ? event.nativeEvent : event;
  return key.isComposing || key.keyCode === 229;
}
