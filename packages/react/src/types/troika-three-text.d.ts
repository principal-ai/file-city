/**
 * The part of troika-three-text that the city uses. The library ships no types of its own.
 */
declare module 'troika-three-text' {
  import type { ColorRepresentation, Material, Mesh } from 'three';

  export class Text extends Mesh {
    text: string;
    fontSize: number;
    color: ColorRepresentation | null;
    anchorX: number | string;
    anchorY: number | string;
    outlineWidth: number | string;
    outlineColor: ColorRepresentation;
    material: Material;
    /** Lays the text out, off the main thread, and calls back when its geometry is ready. */
    sync(callback?: () => void): void;
    dispose(): void;
  }

  /** Draws every Text added to it in one call (two when any has an outline). */
  export class BatchedText extends Text {
    addText(text: Text): void;
    removeText(text: Text): void;
  }
}
