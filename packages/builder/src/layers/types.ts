/**
 * Layer types for file city visualization
 * These define how files and directories can be highlighted and styled
 */

/**
 * Icon configuration for file type visualization
 */
export interface FileTypeIconConfig {
  /** Icon type: emoji character or Lucide icon name */
  type: 'emoji' | 'lucide';
  /** The emoji character or Lucide icon name */
  name: string;
  /** Icon color (hex format) */
  color?: string;
  /** Background color for the icon */
  backgroundColor?: string;
  /** Whether to add a glow effect */
  glow?: boolean;
  /** Scale factor (0-1) relative to building size */
  size?: number;
}

/**
 * Rendering strategy for layer items
 *
 * `'outline'` is for directory items: a line round the directory itself and nothing else. Unlike
 * `'border'`, it is not a highlight of the files under the directory, so they are drawn as they
 * would be without it.
 */
export type LayerRenderStrategy =
  | 'border'
  | 'outline'
  | 'fill'
  | 'glow'
  | 'pattern'
  | 'cover'
  | 'icon'
  | 'custom';

/**
 * A single item in a highlight layer
 * Can represent a file or directory with custom rendering options
 */
export interface LayerItem {
  /** File or directory path (relative to repository root) */
  path: string;
  /** Type of item */
  type: 'file' | 'directory';
  /** Optional render strategy override */
  renderStrategy?: LayerRenderStrategy;
  /** Whether this item responds to pointer events (click, hover) */
  interactive?: boolean;
  /** Cover-specific rendering options */
  coverOptions?: {
    opacity?: number;
    image?: string;
    text?: string;
    textSize?: number;
    backgroundColor?: string;
    borderRadius?: number;
    icon?: string;
    iconSize?: number;
    lucideIcon?: string;
  };
  /** Custom render function (for advanced use cases) */
  customRender?: (
    ctx: CanvasRenderingContext2D,
    bounds: { x: number; y: number; width: number; height: number },
    scale: number,
  ) => void;
}

/**
 * A highlight layer that can highlight multiple files/directories
 * Used for visualization and guided tours
 */
export interface HighlightLayer {
  /** Unique identifier for the layer */
  id: string;
  /** Display name */
  name: string;
  /** Whether the layer is currently enabled/visible */
  enabled: boolean;
  /** Color for the highlight (hex format) */
  color: string;
  /** Opacity (0-1) */
  opacity?: number;
  /** Border width in pixels */
  borderWidth?: number;
  /** Rendering priority (higher renders on top) */
  priority: number;
  /** Items to highlight in this layer */
  items: LayerItem[];
  /** Performance hint - mark layers that change frequently */
  dynamic?: boolean;
}
