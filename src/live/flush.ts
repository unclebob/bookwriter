/**
 * Write once, then write again if the buffer moved during the first write.
 * A second pass is enough: a third would race the next keystroke the same way.
 */
export async function flushUntilClean(write: () => Promise<void>, stillDirty: () => boolean): Promise<void> {
  await write();
  if (stillDirty()) await write();
}
