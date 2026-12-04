/** Choose the primary reference from the slide candidates available to the caller. */
export function selectReferenceSlide<Slide>(candidates: {
  readonly lecture: Slide | null;
  readonly prompt: Slide | null;
  readonly additional: readonly Slide[];
}): Slide | null {
  return candidates.lecture ?? candidates.prompt ?? candidates.additional[0] ?? null;
}
