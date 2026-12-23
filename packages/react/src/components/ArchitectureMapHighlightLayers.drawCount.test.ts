import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { CityData, HighlightLayer } from '@principal-ai/file-city-builder';
import type { Root } from 'react-dom/client';

/**
 * A map that mounts with its data draws its canvas once.
 *
 * It used to draw three times: once on mount, once because two effects
 * replaced state with equal values, and once for the report a ResizeObserver
 * always makes when it starts observing. On a large city each draw is tens of
 * milliseconds of blocked main thread, so the count is worth holding at 1.
 *
 * A draw starts by assigning `canvas.width`, so those assignments are counted.
 */

const CLIENT_SIZE = { width: 800, height: 600 };

let draws = 0;
let resizeObservers: Array<() => void> = [];

// React, react-dom and the component are loaded after the DOM is registered.
let React: typeof import('react');
let createRoot: typeof import('react-dom/client').createRoot;
let act: typeof import('react').act;
let ThemeProvider: React.ComponentType<{ children?: React.ReactNode }>;
let ArchitectureMapHighlightLayers: typeof import('./ArchitectureMapHighlightLayers').ArchitectureMapHighlightLayers;
let cityData: CityData;

/** A 2D context that accepts every call and draws nothing. */
function createFakeContext(): CanvasRenderingContext2D {
  const target: Record<string | symbol, unknown> = {};
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop];
      if (prop === 'measureText') return () => ({ width: 0 });
      return () => undefined;
    },
    set(obj, prop, value) {
      obj[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Long enough for the resize report and the 100 ms zoom debounce to land. */
async function settle() {
  await act(async () => {
    await sleep(250);
  });
}

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  // Layout: happy-dom has none, so give every element a settled size.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => CLIENT_SIZE.width,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => CLIENT_SIZE.height,
  });

  // Count draws, and hand out a context that records nothing.
  const contexts = new WeakMap<object, CanvasRenderingContext2D>();
  Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
    configurable: true,
    get: () => CLIENT_SIZE.width,
    set: () => {
      draws += 1;
    },
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'height', {
    configurable: true,
    get: () => CLIENT_SIZE.height,
    set: () => undefined,
  });
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    let ctx = contexts.get(this);
    if (!ctx) {
      ctx = createFakeContext();
      contexts.set(this, ctx);
    }
    return ctx;
  } as unknown as HTMLCanvasElement['getContext'];

  // Like a browser's: reports once, asynchronously, when it starts observing.
  class FakeResizeObserver {
    private readonly notify: () => void;
    constructor(callback: ResizeObserverCallback) {
      this.notify = () =>
        callback(
          [{ contentRect: { ...CLIENT_SIZE } } as unknown as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
    }
    observe() {
      resizeObservers.push(this.notify);
      setTimeout(this.notify, 0);
    }
    unobserve() {}
    disconnect() {
      resizeObservers = resizeObservers.filter(notify => notify !== this.notify);
    }
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;

  React = await import('react');
  act = React.act;
  ({ createRoot } = await import('react-dom/client'));
  ({ ThemeProvider } = (await import('@principal-ade/industry-theme')) as unknown as {
    ThemeProvider: React.ComponentType<{ children?: React.ReactNode }>;
  });
  ({ ArchitectureMapHighlightLayers } = await import('./ArchitectureMapHighlightLayers'));
  const { createStressTestCityData } = await import('../stories/stress-test-data');
  cityData = createStressTestCityData(200, false);
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

type MapProps = React.ComponentProps<typeof ArchitectureMapHighlightLayers>;

async function mountMap(props: Partial<MapProps> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const render = (next: Partial<MapProps>) =>
    root.render(
      React.createElement(
        ThemeProvider,
        null,
        React.createElement(ArchitectureMapHighlightLayers, {
          cityData,
          fullSize: true,
          enableHover: false,
          showFileNames: false,
          showFileTypeIcons: false,
          isolationMode: 'collapse',
          maxCanvasSize: 1024,
          ...next,
        }),
      ),
    );

  draws = 0;
  await act(async () => {
    render(props);
  });
  await settle();

  return {
    rerender: async (next: Partial<MapProps>) => {
      await act(async () => {
        render(next);
      });
      await settle();
    },
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('ArchitectureMapHighlightLayers draws', () => {
  test('a mount with data and a settled size draws once', async () => {
    const map = await mountMap();
    expect(draws).toBe(1);
    await map.unmount();
  });

  test('a mount with zoom enabled also draws once', async () => {
    const map = await mountMap({ enableZoom: true });
    expect(draws).toBe(1);
    await map.unmount();
  });

  test('a real resize draws again', async () => {
    // With the fit animated, a resize eases over many frames, each one a draw.
    const map = await mountMap({ animateFit: false });
    expect(draws).toBe(1);

    CLIENT_SIZE.width = 640;
    CLIENT_SIZE.height = 480;
    try {
      await act(async () => {
        resizeObservers.forEach(notify => notify());
      });
      await settle();
      expect(draws).toBe(2);

      // The same size reported again is not a resize.
      await act(async () => {
        resizeObservers.forEach(notify => notify());
      });
      await settle();
      expect(draws).toBe(2);
    } finally {
      CLIENT_SIZE.width = 800;
      CLIENT_SIZE.height = 600;
      await map.unmount();
    }
  });

  test('a change of layers draws again, the same layers do not', async () => {
    const layers: HighlightLayer[] = [
      {
        id: 'picked',
        name: 'Picked',
        enabled: true,
        color: '#3b82f6',
        priority: 1,
        items: [{ path: cityData.buildings[0].path, type: 'file' }],
      },
    ];
    const map = await mountMap();
    expect(draws).toBe(1);

    await map.rerender({ highlightLayers: layers });
    expect(draws).toBe(2);

    await map.rerender({ highlightLayers: layers });
    expect(draws).toBe(2);

    await map.unmount();
  });
});
