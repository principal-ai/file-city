/**
 * CityLook - how the city is lit and finished.
 *
 * `flat` is the city as it used to be drawn: unlit colours, no shadows, no
 * tone mapping. `cinematic`, the default, lights the buildings, lets them cast soft
 * shadows on each other and on the ground, darkens the gaps between them, and
 * rolls bright colours off with a tone curve that keeps their hue.
 */
import { createContext, useContext, useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export type CityLook = 'flat' | 'cinematic';

export const CityLookContext = createContext<CityLook>('cinematic');

export const useCityLook = (): CityLook => useContext(CityLookContext);

/** Whether the cinematic look also blurs what is nearer or farther than the middle of the city. */
export const CityDepthOfFieldContext = createContext(false);

/**
 * Takes over drawing the frame for the cinematic look: the scene, then the
 * darkening in the gaps between buildings, then the tone curve.
 */
export function CinematicRender({ citySize }: { citySize: number }) {
  const { gl, scene, camera, size } = useThree();
  const depthOfField = useContext(CityDepthOfFieldContext);

  const { made: composer, blur } = useMemo(() => {
    const made = new EffectComposer(gl);
    made.addPass(new RenderPass(scene, camera));
    const gaps = new GTAOPass(scene, camera, 1, 1);
    gaps.updateGtaoMaterial({ radius: citySize * 0.035, distanceExponent: 1.4, thickness: 1.2, scale: 1.15, samples: 16 });
    gaps.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    made.addPass(gaps);
    // The blur grows with distance from the plane in focus, and stops growing at maxblur.
    const blur = depthOfField
      ? new BokehPass(scene, camera, { focus: citySize, aperture: 0.012 / (citySize * 0.7), maxblur: 0.012 })
      : null;
    if (blur) {
      // The stock shader makes every pixel opaque, which would paint over whatever is behind the canvas.
      blur.materialBokeh.fragmentShader = blur.materialBokeh.fragmentShader.replace('gl_FragColor.a = 1.0;', '');
      blur.materialBokeh.needsUpdate = true;
      made.addPass(blur);
    }
    made.addPass(new OutputPass());
    return { made, blur };
  }, [gl, scene, camera, citySize, depthOfField]);

  useEffect(() => {
    composer.setPixelRatio(gl.getPixelRatio());
    composer.setSize(size.width, size.height);
  }, [composer, gl, size.width, size.height]);

  useEffect(() => {
    const before = { curve: gl.toneMapping, exposure: gl.toneMappingExposure };
    return () => {
      gl.toneMapping = before.curve;
      gl.toneMappingExposure = before.exposure;
      composer.dispose();
    };
  }, [composer, gl]);

  // A render priority above zero tells the canvas this component draws the frame.
  useFrame(() => {
    gl.toneMapping = THREE.NeutralToneMapping;
    gl.toneMappingExposure = 1;
    // The city sits around the origin, so that is the distance kept sharp.
    if (blur) (blur.uniforms as Record<string, { value: number }>).focus.value = camera.position.length();
    composer.render();
  }, 1);

  return null;
}
