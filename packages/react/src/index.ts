// Main component export
export {
  ArchitectureMapHighlightLayers,
  type ArchitectureMapHighlightLayersProps,
} from './components/ArchitectureMapHighlightLayers';

// Multi-city layout math — shared by the 2D and 3D renderers.
export {
  resolveSourceOffsets,
  computeGlobalBounds,
  type GlobalBounds,
} from './utils/citySourceLayout';

// Layer and rendering types
export {
  type LayerRenderStrategy,
  type LayerItem,
  type HighlightLayer,
  LayerIndex,
} from './render/client/drawLayeredBuildings';

// React-specific types
export { type MapInteractionState, type MapDisplayOptions } from './types/react-types';

// Utility functions
export {
  filterCityDataForSelectiveRender,
  filterCityDataForSubdirectory,
  filterCityDataForMultipleDirectories,
} from './builder/cityDataUtils';

// File color highlight layer utilities
export {
  createFileColorHighlightLayers,
  getDefaultFileColorConfig,
  getFileColorMapping,
} from './utils/fileColorHighlightLayers';

export type {
  ColorLayerConfig,
  FileSuffixConfig,
  FileSuffixColorConfig,
  FileTypeIconConfig,
} from './utils/fileColorHighlightLayers';

// File color override utilities for development
export { devFileColorOverrides, mergeFileColorConfig } from './utils/fileColorOverrides';

// File type icon utilities
export { extractIconConfig, getFileTypeIcon, drawFileTypeIcon } from './utils/fileTypeIcons';

// Re-export commonly used types from builder
export type {
  CityData,
  CityBuilding,
  CityDistrict,
  SelectiveRenderOptions,
  Bounds2D,
  Position3D,
} from '@principal-ai/file-city-builder';

// Re-export MultiVersionCityBuilder which was requested
export { MultiVersionCityBuilder } from '@principal-ai/file-city-builder';

// Export the useCodeCityData hook
export { useCodeCityData } from './hooks/useCodeCityData';
export type { UseCodeCityDataOptions, UseCodeCityDataReturn } from './hooks/useCodeCityData';

// Export the useCityTransition hook for animating between city data states
export { useCityTransition } from './hooks/useCityTransition';
export type { UseCityTransitionOptions, UseCityTransitionReturn } from './hooks/useCityTransition';

// Export the useDirectoryHide hook for animating hiding/showing a directory
export { useDirectoryHide } from './hooks/useDirectoryHide';
export type { UseDirectoryHideOptions, UseDirectoryHideReturn } from './hooks/useDirectoryHide';

// Export the useCitySourceTransition hook for single-city → multi-source grid animation
export { useCitySourceTransition } from './hooks/useCitySourceTransition';
export type {
  UseCitySourceTransitionOptions,
  UseCitySourceTransitionReturn,
} from './hooks/useCitySourceTransition';

// Package-separation helpers (build before/after states for the transition)
export { buildPackageSources } from './utils/buildPackageSources';
export { splitCityByRoots, REST_PIECE } from './utils/splitCityByRoots';
export type { CityPiece } from './utils/splitCityByRoots';
export type {
  PackageSourceInput,
  PackageCitySource,
  BuildPackageSourcesResult,
  BuildPackageSourcesOptions,
} from './utils/buildPackageSources';

// Re-export FileTree type for convenience
export type { FileTree } from '@principal-ai/file-city-builder';

// Export React Flow based city view component
export {
  CityViewWithReactFlow,
  type CityViewWithReactFlowProps,
} from './components/CityViewWithReactFlow';

// Re-export theme utilities for consumers
export { ThemeProvider, useTheme } from '@principal-ade/industry-theme';

// 3D visualization component
export {
  FileCity3D,
  resetCamera,
  getCameraAngle,
  getCameraPosition,
  getCameraTarget,
  getCameraTilt,
  rotateCameraTo,
  rotateCameraBy,
  tiltCameraTo,
  tiltCameraBy,
  moveCameraTo,
  setCameraFlatView,
  setCameraTarget,
  DEFAULT_FLAT_PATTERNS,
  DEFAULT_CAMERA_CONTROLS,
  calculateBuildingHeight,
  projectToCanvas,
} from './components/FileCity3D';
export type {
  FileCity3DProps,
  AnimationConfig,
  HighlightLayer as FileCity3DHighlightLayer,
  IsolationMode,
  HeightScaling,
  FlatPattern,
  ElevatedScopePanel,
  DirectoryOutlineLiftTargets,
  SelectionStyle,
  CameraControlsConfig,
  MouseDragAction,
  TouchOneAction,
  TouchTwoAction,
  WheelAction,
  OnCameraFrame,
  CanvasPoint,
  CitySource,
} from './components/FileCity3D';

// Re-export HighlightLayer from FileCity3D with distinct name to avoid conflict
// with the 2D HighlightLayer from drawLayeredBuildings
export type { HighlightLayer as FileCity3DHL } from './components/FileCity3D';

// Folder-driven elevated panels (file-tree expansion → 3D umbrella tiles)
export {
  buildFolderElevatedPanels,
  buildFolderIndex,
  hashFolderColor,
} from './utils/folderElevatedPanels';
export type { BuildFolderElevatedPanelsOptions } from './utils/folderElevatedPanels';

// Visualization resolution utilities
// See docs/VISUALIZATION_STATE_RESOLUTION.md for documentation
export { resolveVisualizationIntent } from './utils/visualizationResolution';
export type {
  VisualizationIntent,
  ResolvedVisualizationState,
} from './utils/visualizationResolution';

// Many repositories as one cheap backdrop, and something to walk its streets
export { RepoSkyline, SkylineWalker, layoutSkyline, findStreetPath, useSkylineLayout } from './components/RepoSkyline';
export type {
  RepoSkylineProps,
  SkylineRepo,
  SkylineBlock,
  SkylineStats,
  SkylineLayout,
  SkylineStreets,
  SkylinePoint,
  PlacedRepo,
  SkylineWalkerProps,
  SkylineWalkerStatus,
} from './components/RepoSkyline';
