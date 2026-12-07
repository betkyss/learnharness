// The factory's event bus: frames for every open stream (pages, UI commands) and a "something changed" signal that
// makes each stream send a fresh state frame.
import type { Frame } from "@tsf/shared";

export class Bus {
  private frames = new Set<(frame: Frame) => void>();
  private changes = new Set<() => void>();

  /** Send a frame to every open stream. */
  emit(frame: Frame): void {
    for (const fn of this.frames) fn(frame);
  }

  /** Factory state changed: streams send a new state frame (coalesced). */
  changed(): void {
    for (const fn of this.changes) fn();
  }

  onFrame(fn: (frame: Frame) => void): () => void {
    this.frames.add(fn);
    return () => void this.frames.delete(fn);
  }

  onChange(fn: () => void): () => void {
    this.changes.add(fn);
    return () => void this.changes.delete(fn);
  }
}
