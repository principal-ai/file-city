/**
 * CityLights - Shared lighting rig for FileCity3D
 *
 * Provides ambient, hemisphere, and directional lighting for the city scene.
 * Extracted from CityScene so multiple CityContent instances share one set
 * of lights in a multi-city layout.
 */
import { CinematicRender, useCityLook } from './CityLook';

export interface CityLightsProps {
  citySize: number;
}

export function CityLights({ citySize }: CityLightsProps) {
  const look = useCityLook();

  if (look === 'cinematic') {
    // One large warm key that casts the shadows, a cool fill from the other
    // side, and little ambient light, so the shadows keep their depth.
    return (
      <>
        <ambientLight intensity={0.3} />
        <hemisphereLight args={['#dfe9ff', '#20242e', 0.55]} position={[0, citySize, 0]} />
        <directionalLight
          position={[-citySize * 0.7, citySize * 1.1, citySize * 0.55]}
          color="#fff1dc"
          intensity={2.4}
          castShadow
          shadow-mapSize={[4096, 4096]}
          shadow-bias={-0.0004}
          shadow-normalBias={citySize * 0.0006}
          shadow-camera-left={-citySize}
          shadow-camera-right={citySize}
          shadow-camera-top={citySize}
          shadow-camera-bottom={-citySize}
          shadow-camera-near={citySize * 0.1}
          shadow-camera-far={citySize * 4}
        />
        <directionalLight position={[citySize * 0.8, citySize * 0.7, -citySize * 0.6]} color="#cfe0ff" intensity={0.5} />
        {/* The ground only shows where a building's shadow falls on it. */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.05, 0]} receiveShadow renderOrder={-1}>
          <planeGeometry args={[citySize * 4, citySize * 4]} />
          <shadowMaterial transparent opacity={0.4} depthWrite={false} />
        </mesh>
        <CinematicRender citySize={citySize} />
      </>
    );
  }

  return (
    <>
      <ambientLight intensity={1.2} />
      <hemisphereLight args={['#ddeeff', '#667788', 0.8]} position={[0, citySize, 0]} />
      <directionalLight
        position={[citySize, citySize * 1.5, citySize * 0.5]}
        intensity={2}
        castShadow
        shadow-mapSize={[2048, 2048]}
      />
      <directionalLight
        position={[-citySize * 0.5, citySize * 0.8, -citySize * 0.5]}
        intensity={1}
      />
      <directionalLight position={[citySize * 0.3, citySize, citySize]} intensity={0.6} />
    </>
  );
}
