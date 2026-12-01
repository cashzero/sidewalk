import { strict as assert } from 'node:assert';
import { Texture } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

/** Let geometry tests read embedded PNG metadata without a browser image decoder. */
export function modelGltfLoader() {
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register((parser) => ({
    name: 'test-embedded-png',
    loadTexture(index) {
      const image = parser.json.images?.[parser.json.textures[index].source];
      if (image?.mimeType !== 'image/png' || image.bufferView === undefined) return null;
      return parser.getDependency('bufferView', image.bufferView).then((buffer: ArrayBuffer) => {
        const png = new DataView(buffer);
        assert.equal(png.getBigUint64(0), 0x89504e470d0a1a0an);
        assert.equal(png.getUint32(12), 0x49484452); // IHDR
        const width = png.getUint32(16), height = png.getUint32(20);
        assert.ok(width > 0 && height > 0);
        const texture = new Texture({ width, height });
        texture.userData.pngBytes = buffer.byteLength;
        return texture;
      });
    },
  }));
}
