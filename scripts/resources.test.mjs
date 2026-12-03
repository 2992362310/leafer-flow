import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule, uiVue, coreRequire, createOverlayRegistry, createDocumentRuntime, createNodeProjection, createEmitter } from './runtime-helpers.mjs';

test('image filter settings normalize and round-trip Leafer filter entries', () => {
  const filters = loadModule('packages/core/src/document/image-filters.ts');
  assert.equal(JSON.stringify(filters.normalizeImageFilterSettings({ exposure: 4, contrast: -0.5, unknown: 1 })), JSON.stringify({
    exposure: 1,
    contrast: -0.5,
    saturation: 0,
  }));
  const runtimeFilters = filters.toLeaferImageFilters({ exposure: 0, saturation: 0.3 });
  assert.equal(runtimeFilters.length, 1);
  assert.equal(runtimeFilters[0].type, 'saturation');
  assert.equal(runtimeFilters[0].value, 0.3);
  assert.equal(JSON.stringify(filters.fromLeaferImageFilters(runtimeFilters)), JSON.stringify({
    exposure: 0,
    contrast: 0,
    saturation: 0.3,
  }));
});

test('binary asset store supports put, get and delete', async () => {
  const { BinaryAssetStore } = loadModule('packages/core/src/document/binary-asset-store.ts', {}, {
    navigator: undefined,
    Blob,
  });
  const store = new BinaryAssetStore();
  const asset = new Blob(['media-bytes'], { type: 'video/mp4' });
  await store.put('asset-test', asset);
  const restored = await store.get('asset-test');
  assert.equal(await restored.text(), 'media-bytes');
  await store.delete('asset-test');
  assert.equal(await store.get('asset-test'), undefined);
});

test('overlay registration accepts plugin ids and release handles cannot remove replacements', () => {
  const registry = createOverlayRegistry();
  let changes = 0;
  const unsubscribe = registry.subscribe(() => changes++);
  const panel = { id: 'example.custom-panel', label: 'Custom panel', component: {}, visibilityMode: 'open-prop', pluginId: 'example' };
  const release = registry.register(panel);
  assert.equal(changes, 1);
  assert.throws(() => registry.register(panel), /already registered/);
  release();
  assert.equal(changes, 2);
  const replacement = { ...panel };
  registry.register(replacement);
  release();
  assert.equal(registry.list()[0], replacement);
  registry.unregisterByPlugin('example');
  assert.equal(registry.list().length, 0);
  assert.equal(changes, 4);
  unsubscribe();
  registry.register(panel);
  assert.equal(changes, 4);
});

test('dynamic dock metadata is instance scoped and unload removes active flyouts', () => {
  const storage = new Map();
  const { createPanelDock } = loadModule('packages/ui/src/composables/usePanelDock.ts', { vue: uiVue }, {
    window: {
      localStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
      }
    },
  });
  const first = createPanelDock();
  const second = createPanelDock();
  const meta = { id: 'example.custom-panel', label: 'Custom panel', icon: 'settings' };
  first.syncPanels([meta]);
  second.syncPanels([meta]);
  first.dockPanel(meta.id);
  assert.equal(first.dockedPanels.value.find(panel => panel.id === meta.id)?.label, 'Custom panel');
  assert.equal(first.isFlyoutOpen(meta.id), true);
  assert.equal(second.isPanelDocked(meta.id), false);
  first.syncPanels([]);
  assert.equal(first.dockedPanels.value.some(panel => panel.id === meta.id), false);
  assert.equal(first.activeFlyoutId.value, null);
  assert.equal(first.isPanelDocked(meta.id), false);
});

test('resources prepare portable content and deduplicate atomic node imports', async () => {
  const { document, commands, resources } = createDocumentRuntime();
  const file = new Blob(['image-content'], { type: 'image/png' });
  const first = await resources.prepare(file);
  const repeated = await resources.prepare(file);
  assert.equal(first.id, repeated.id);
  const streamed = await resources.importStream(first, file.stream());
  assert.equal(streamed.id, first.id);
  await assert.rejects(resources.importStream({ ...first, size: 1 }, new Blob(['bad']).stream()), /metadata mismatch/);
  assert.equal(await (await resources.getBlob(first.id)).text(), 'image-content');
  assert.equal(Object.keys(document.snapshot().assets).length, 0);
  commands.insertNode({ id: 'image-one', type: 'Image', version: 1, data: { assetId: first.id }, children: [] }, undefined, [first]);
  commands.insertNode({ id: 'image-two', type: 'Image', version: 1, data: { nested: { assetIds: [first.id] }, assetId: first.id }, children: [] }, undefined, [repeated]);
  assert.equal(Object.keys(document.snapshot().assets).length, 1);
  assert.equal(document.getNode('image-two').data.assetId, first.id);
  assert.equal(document.getNode('image-two').data.nested.assetIds[0], first.id);
  const packaged = JSON.parse(JSON.stringify(document.snapshot()));
  assert.ok(resources.resolve(first.id, packaged).startsWith('blob:'));
  assert.equal(packaged.assets[first.id].source, undefined);
  assert.ok(JSON.stringify(packaged).length < 1000);
  const restored = createDocumentRuntime();
  await restored.resources.importStream(first, file.stream());
  await restored.resources.hydrateAssets(packaged.assets);
  restored.document.replace(packaged, 'load', 'Restore packaged resource');
  assert.ok(restored.resources.resolve(first.id).startsWith('blob:'));
  const second = await resources.prepare(new Blob(['second-image'], { type: 'image/png' }));
  const invalidAsset = { ...first, source: 'blob:temporary' };
  await assert.rejects(restored.resources.hydrateAssets({ invalid: invalidAsset }), /restore document resources/);
  await assert.rejects(restored.resources.getBlob(second.id), /Missing stored resource/);
});

test('document packages stream binary assets and restore metadata-only documents', async () => {
  const state = createDocumentRuntime();
  const model = loadModule('packages/core/src/document/model.ts', {
    './resources': loadModule('packages/core/src/document/resources.ts', {
      './binary-asset-store': {}, '@noble/hashes/sha2.js': coreRequire('@noble/hashes/sha2.js'),
    }),
  }, { crypto });
  const archive = loadModule('packages/core/src/document/document-package.ts', {
    fflate: coreRequire('fflate'), './model': model,
  }, { Blob, TextEncoder, TextDecoder, Uint8Array, TransformStream });
  const asset = await state.resources.prepare(new Blob(['media bytes'], { type: 'video/mp4' }));
  state.commands.insertNode({ id: 'media', type: 'Video', version: 1, data: { assetId: asset.id }, children: [] }, undefined, [asset]);
  const snapshot = state.document.snapshot();
  const file = await archive.exportDocumentPackage(snapshot, state.resources);
  const restored = createDocumentRuntime();
  await assert.rejects(
    archive.importDocumentPackage({ size: 650 * 1024 * 1024 + 1 }, restored.resources),
    /package exceeds the size limit/,
  );
  const imported = await archive.importDocumentPackage(file, restored.resources);
  restored.document.replace(imported, 'load', 'Package');
  assert.deepEqual(structuredClone(imported), snapshot);
  assert.equal(await (await restored.resources.getBlob(asset.id)).text(), 'media bytes');
  assert.equal(JSON.stringify(imported).includes('base64'), false);
  await assert.rejects(archive.importDocumentPackage(new Blob(['invalid']), restored.resources));
  const { zipSync } = coreRequire('fflate');
  const manifest = new TextEncoder().encode(JSON.stringify(snapshot));
  await assert.rejects(archive.importDocumentPackage(new Blob([zipSync({ 'document.json': manifest }, { level: 0 })]), restored.resources), /incomplete/);
  await assert.rejects(archive.importDocumentPackage(new Blob([zipSync({
    'document.json': manifest,
    [`assets/${asset.id}`]: new TextEncoder().encode('wrong bytes'),
  }, { level: 0 })]), restored.resources), /hash mismatch/);
  assert.equal(await (await restored.resources.getBlob(asset.id)).text(), 'media bytes');
  await assert.rejects(archive.importDocumentPackage(new Blob([zipSync({ 'document.json': manifest })]), restored.resources), /unsupported package/);
});

test('media runtime restores video position, observes ended/errors and releases audio', async () => {
  class Media extends EventTarget {
    paused = true;
    currentTime = 0;
    duration = 10;
    readyState = 1;
    async play() { this.paused = false; this.dispatchEvent(new Event('play')); }
    pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
    removeAttribute() { this.src = ''; }
    load() { }
  }
  const { MediaController } = loadModule('packages/core/src/core/media-controller.ts', {}, {
    window: { document: { createElement: () => new Media() } },
  });
  const app = createEmitter();
  let video = new Media();
  const getView = () => ({ decoder: { decoder: video }, play() { }, pause() { video.pause(); }, set currentTime(value) { video.currentTime = value; } });
  const runtime = new MediaController(app, { resolve: () => 'blob:media' }, getView);
  const nodes = [
    { id: 'video', type: 'Video', data: { assetId: 'v', volume: 0.5, muted: true }, children: [] },
    { id: 'audio', type: 'Audio', data: { assetId: 'a', volume: 0.8 }, children: [] },
  ];
  runtime.sync({ nodes });
  await runtime.toggle('video');
  video.currentTime = 7;
  video.dispatchEvent(new Event('timeupdate'));
  runtime.beforeRender();
  video = new Media();
  runtime.sync({ nodes });
  await Promise.resolve();
  assert.equal(video.currentTime, 7);
  assert.equal(video.paused, false);
  assert.equal(video.volume, 0.5);
  video.paused = true;
  video.dispatchEvent(new Event('ended'));
  assert.equal(runtime.getState('video').paused, true);
  video.error = { message: 'decode failed' };
  video.dispatchEvent(new Event('error'));
  assert.equal(runtime.getState('video').error, 'decode failed');
  await runtime.toggle('audio');
  assert.equal(runtime.getState('audio').paused, false);
  runtime.seek('audio', 20);
  assert.equal(runtime.getState('audio').currentTime, 10);
  runtime.reset();
  assert.equal(runtime.getState('audio').paused, true);
  runtime.dispose();
  assert.equal(app.count(), 0);
});

test('resources reject invalid references, nonportable sources and capacity violations atomically', async () => {
  const { document, commands, resources } = createDocumentRuntime({ maxAssetBytes: 4, maxDocumentBytes: 5 });
  assert.throws(() => resources.validateFile(new Blob(['12345'], { type: 'image/png' })), /size limit/);
  assert.throws(() => resources.validateFile(new Blob(['1'])), /MIME type/);
  await assert.rejects(resources.prepare(new Blob(['12345'], { type: 'text/plain' })), /size limit/);
  const first = await resources.prepare(new Blob(['123'], { type: 'text/plain' }));
  commands.insertNode({ id: 'first', type: 'Rect', version: 1, data: { nested: { assetId: first.id } }, children: [] }, undefined, [first]);
  const revision = document.revision;
  const second = await resources.prepare(new Blob(['456'], { type: 'text/plain' }));
  assert.throws(() => commands.insertNode({ id: 'second', type: 'Rect', version: 1, data: {}, children: [] }, undefined, [second]), /size limit/);
  assert.equal(document.revision, revision);
  assert.equal(document.getNode('second'), undefined);
  assert.equal(resources.pruneUnused(), 1);
  assert.throws(() => commands.updateNode('first', { nested: { assetId: 'missing' } }), /Missing document asset/);
  assert.throws(() => commands.insertNode({ id: 'bad', type: 'Image', version: 1, data: { assetId: first.id }, children: [] }, undefined, [{ ...first, source: 'blob:temporary' }]), /unsupported fields/);
  assert.equal(document.revision, revision);
});

test('default media limits support larger files while bounding total document assets', () => {
  const { resources } = createDocumentRuntime();
  const mib = 1024 * 1024;
  const virtualFile = (size, type) => ({ size, type });
  assert.doesNotThrow(() => resources.validateFile(virtualFile(512 * mib, 'video/mp4')));
  assert.throws(() => resources.validateFile(virtualFile(512 * mib + 1, 'video/mp4')), /Video resource.*size limit/);
  assert.doesNotThrow(() => resources.validateFile(virtualFile(100 * mib, 'image/png')));
  assert.throws(() => resources.validateFile(virtualFile(100 * mib + 1, 'image/png')), /Resource.*size limit/);

  const asset = (key, size, mimeType) => ({
    id: `asset-${key.repeat(64)}`,
    size,
    mimeType,
  });
  assert.doesNotThrow(() => resources.validate({
    assets: {
      video: asset('a', 512 * mib, 'video/mp4'),
      image: asset('b', 100 * mib, 'image/png'),
      audio: asset('c', 28 * mib, 'audio/mpeg'),
    }
  }));
  assert.throws(() => resources.validate({
    assets: {
      video: asset('a', 512 * mib, 'video/mp4'),
      image: asset('b', 100 * mib, 'image/png'),
      audio: asset('c', 28 * mib + 1, 'audio/mpeg'),
    }
  }), /Document resource size limit/);
});

test('image filter projection preserves the embedded asset and filter settings', async () => {
  const { document, commands, resources, adapter } = createNodeProjection();
  const asset = await resources.prepare(new Blob(['filtered-image'], { type: 'image/png' }));
  commands.insertNode({
    id: 'filtered-image', type: 'Image', version: 1,
    data: { assetId: asset.id, width: 80, height: 40, imageFilters: { exposure: 0.4, contrast: 0, saturation: -0.2 } },
    children: [],
  }, undefined, [asset]);

  const snapshot = document.snapshot();
  adapter.render(snapshot);
  const view = adapter.getNode('filtered-image');
  assert.equal(view.fill.type, 'image');
  assert.equal(view.fill.url, resources.resolve(asset.id));
  assert.deepEqual(structuredClone(view.fill.filter), [
    { type: 'exposure', value: 0.4 },
    { type: 'saturation', value: -0.2 },
  ]);

  const roundTrip = adapter.readInteraction(snapshot);
  assert.equal(roundTrip.nodes[0].data.assetId, asset.id);
  assert.equal(roundTrip.nodes[0].data.imageFilters.exposure, 0.4);
  assert.equal(roundTrip.nodes[0].data.imageFilters.saturation, -0.2);
  assert.equal(roundTrip.nodes[0].data.fill, undefined);
  assert.equal(Object.keys(roundTrip.assets).length, 1);
});

test('video node projection preserves its asset but not transient playback state', async () => {
  const { document, commands, resources, adapter } = createNodeProjection();
  const asset = await resources.prepare(new Blob(['video-content'], { type: 'video/mp4' }));
  commands.insertNode({
    id: 'video', type: 'Video', version: 1,
    data: { assetId: asset.id, width: 640, height: 360, muted: true, loop: false },
    children: [],
  }, undefined, [asset]);

  const snapshot = document.snapshot();
  adapter.render(snapshot);
  const view = adapter.getNode('video');
  assert.equal(view.tag, 'Video');
  assert.equal(view.url, `${resources.resolve(asset.id)}#video`);
  view.currentTime = 3;
  view.paused = false;

  const roundTrip = adapter.readInteraction(snapshot);
  assert.equal(roundTrip.nodes[0].data.assetId, asset.id);
  assert.equal(roundTrip.nodes[0].data.muted, true);
  assert.equal(roundTrip.nodes[0].data.currentTime, undefined);
  assert.equal(roundTrip.nodes[0].data.paused, undefined);
  assert.equal(Object.keys(roundTrip.assets).length, 1);
});
