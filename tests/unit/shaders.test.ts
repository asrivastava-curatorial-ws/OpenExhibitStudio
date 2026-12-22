import { describe, expect, it } from 'vitest';
import { compileIsf, compileShadertoy, evalSize, fromShadertoyJson, parseIsfHeader } from '../../src/engine/live/shaders';

const ISF = `/*{
  "DESCRIPTION": "test",
  "INPUTS": [
    { "NAME": "inputImage", "TYPE": "image" },
    { "NAME": "amount", "TYPE": "float", "DEFAULT": 0.25, "MIN": 0, "MAX": 2 },
    { "NAME": "mode", "TYPE": "long", "VALUES": [0, 10, 20], "LABELS": ["A", "B", "C"], "DEFAULT": 10 },
    { "NAME": "flash", "TYPE": "event" },
    { "NAME": "tint", "TYPE": "color", "DEFAULT": [1, 0.5, 0, 1] },
    { "NAME": "where", "TYPE": "point2D", "DEFAULT": [960, 270], "MIN": [0, 0], "MAX": [1920, 1080] },
    { "NAME": "mask", "TYPE": "image" },
    { "NAME": "wave", "TYPE": "audio" },
  ],
  "PASSES": [ { "TARGET": "blurA", "WIDTH": "$WIDTH/2", "HEIGHT": "floor($HEIGHT*0.5)", "PERSISTENT": true }, {} ],
}*/
#version 120
void main() {
  vec4 a = IMG_THIS_PIXEL(inputImage);
  vec4 b = IMG_PIXEL(blurA, gl_FragCoord.xy * 0.5);
  vec2 s = IMG_SIZE(mask);
  gl_FragColor = mix(a, b, amount) * texture2D(mask, vv_FragNormCoord);
}`;

describe('ISF import', () => {
  it('reads a tolerant header', () => {
    const { json } = parseIsfHeader('/*{ "INPUTS": [ { "NAME": "x", "TYPE": "float", }, ], }*/ void main(){}');
    expect(json.INPUTS[0].NAME).toBe('x');
    expect(() => parseIsfHeader('void main(){}')).toThrow(/ISF/);
  });
  it('turns inputs into parameters and the effect input into the picture', () => {
    const p = compileIsf(ISF);
    expect(p.role).toBe('effect');
    expect(p.inputImage).toBe('inputImage');
    const kinds = Object.fromEntries(p.params.map((x) => [x.key, x.kind]));
    expect(kinds).toEqual({ amount: 'float', mode: 'choice', flash: 'bool', tint: 'color', where: 'point', mask: 'image' });
    expect(p.params.find((x) => x.key === 'mode')!.default).toBe(1);
    expect(p.values.mode).toEqual([0, 10, 20]);
    expect(p.params.find((x) => x.key === 'tint')!.default).toBe('#ff8000ff');
    // Pixel points become 0…1 (y down) parameters.
    expect(p.pixelPoints).toEqual(['where']);
    expect(p.params.find((x) => x.key === 'where')!.default).toEqual([0.5, 0.75]);
    expect(p.audio.wave).toEqual(['wave']);
  });
  it('rewrites image macros and desktop GLSL for WebGL2', () => {
    const p = compileIsf(ISF);
    expect(p.passes).toHaveLength(2);
    expect(p.passes[0]).toMatchObject({ target: 'blurA', persistent: true, width: '$WIDTH/2' });
    const f = p.passes[1].frag;
    expect(f).toContain('texture(inputImage, isf_FragNormCoord)');
    expect(f).toContain('_isfPixel(blurA, _blurA_imgSize,');
    expect(f).toContain('_mask_imgSize');
    expect(f).toContain('texture(mask, isf_FragNormCoord)');
    expect(f).not.toContain('#version');
    expect(f).toContain('uniform sampler2D blurA;');
  });
  it('evaluates pass sizes', () => {
    expect(evalSize('$WIDTH/2', { WIDTH: 1920 }, 7)).toBe(960);
    expect(evalSize('floor($HEIGHT*0.5)', { HEIGHT: 1081 }, 7)).toBe(540);
    expect(evalSize('max($WIDTH, 64.0)', { WIDTH: 10 }, 7)).toBe(64);
    expect(evalSize('alert(1)', {}, 7)).toBe(7);
    expect(evalSize(undefined, {}, 7)).toBe(7);
  });
  it('treats a shader without inputImage as a source', () => {
    expect(compileIsf('/*{ "INPUTS": [] }*/ void main(){ gl_FragColor = vec4(1.0); }').role).toBe('source');
  });
});

describe('Shadertoy import', () => {
  it('makes parameters from annotated uniforms and keeps buffers in order', () => {
    const p = compileShadertoy({
      code: 'uniform float speed; // Speed [0, 4, 1]\nuniform vec3 colour;\nvoid mainImage(out vec4 o, in vec2 f){ o = texture(iChannel0, f / iResolution.xy) * speed; }',
      common: 'float k = 1.0;',
      buffers: [{ name: 'A', code: 'void mainImage(out vec4 o, in vec2 f){ o = vec4(iMouse.x); }', channels: ['self'] }],
      channels: ['A'],
      role: 'source',
    });
    expect(p.params.map((x) => [x.key, x.kind])).toEqual([['speed', 'float'], ['colour', 'color'], ['iMouse', 'point']]);
    expect(p.params[0]).toMatchObject({ label: 'Speed', min: 0, max: 4, default: 1 });
    expect(p.passes.map((x) => x.target)).toEqual(['A', '']);
    expect(p.passes[0].persistent).toBe(true);
    expect(p.passes[1].frag).toContain('float k = 1.0;');
    expect(p.passes[1].frag).toContain('isf_FragColor = vec4(c.rgb, 1.0)');
  });
  it('reads the API JSON with buffers and their links', () => {
    const json = JSON.stringify({
      Shader: {
        info: { id: 'abc123', name: 'Trails', username: 'someone' },
        renderpass: [
          { type: 'buffer', name: 'Buffer A', code: 'void mainImage(out vec4 o, in vec2 f){ o = vec4(1.0); }', inputs: [{ channel: 0, ctype: 'buffer', id: '257' }], outputs: [{ id: '257' }] },
          { type: 'image', name: 'Image', code: 'void mainImage(out vec4 o, in vec2 f){ o = texture(iChannel0, f); }', inputs: [{ channel: 0, ctype: 'buffer', id: '257' }, { channel: 1, ctype: 'texture', id: '8' }, { channel: 2, ctype: 'mic', id: '9' }], outputs: [] },
          { type: 'common', code: '#define X 1' },
        ],
      },
    });
    const [s] = fromShadertoyJson(json);
    expect(s).toMatchObject({ name: 'Trails', format: 'shadertoy', role: 'source', common: '#define X 1', channels: ['A', 'noise', 'audio', ''] });
    expect(s.buffers).toEqual([{ name: 'A', code: expect.stringContaining('mainImage'), channels: ['A', '', '', ''] }]);
    expect(s.source).toContain('abc123');
  });
});
