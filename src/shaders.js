export const FULLSCREEN_VERTEX_SHADER = `#version 300 es
precision highp float;

out vec2 vUv;

void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = pos * 0.5;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const EXTRACT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2DArray uFrames;
uniform sampler2D uFreezeTex;
uniform sampler2D uPrevTrailTex;

uniform int uCurrLayer;
uniform int uDelayLayer;
uniform ivec3 uRgbLayers;

uniform int uMode;       // 0=classic, 1=absdiff, 2=rgb-shift, 3=rgb-motion, 4=freeze
uniform float uGain;
uniform float uThreshold;
uniform int uGrayscale;
uniform float uTrailDecay;
uniform float uSplitPos;
uniform int uApplySplit;
uniform vec2 uResolution;

vec3 sampleLayer(int layer, vec2 uv) {
  return texture(uFrames, vec3(uv, float(layer))).rgb;
}

void main() {
  vec2 srcUv = vec2(vUv.x, 1.0 - vUv.y);

  if (uApplySplit == 1) {
    if (uSplitPos >= 0.999) {
      fragColor = vec4(sampleLayer(uCurrLayer, srcUv), 1.0);
      return;
    }
    if (uSplitPos > 0.001) {
      float splitPx = floor(uSplitPos * uResolution.x) + 0.5;
      if (abs(gl_FragCoord.x - splitPx) <= 0.5) {
        fragColor = vec4(74.0 / 255.0, 74.0 / 255.0, 85.0 / 255.0, 1.0);
        return;
      }
      if (vUv.x < uSplitPos) {
        fragColor = vec4(sampleLayer(uCurrLayer, srcUv), 1.0);
        return;
      }
    }
  }

  vec3 color;

  if (uMode == 2) {
    // RGB-Shift: temporal per-channel split (does not sample uCurrLayer)
    color = vec3(
      sampleLayer(uRgbLayers.x, srcUv).r,
      sampleLayer(uRgbLayers.y, srcUv).g,
      sampleLayer(uRgbLayers.z, srcUv).b
    );
  } else {
    vec3 curr = sampleLayer(uCurrLayer, srcUv);
    if (uMode == 0) {
      // Classic Posy: 50% blend with inverted delayed frame + signed gain around 0.5
      vec3 delayed = sampleLayer(uDelayLayer, srcUv);
      vec3 rawDiff = curr - delayed;
      vec3 gated = sign(rawDiff) * max(abs(rawDiff) - vec3(uThreshold), 0.0);
      color = vec3(0.5) + 0.5 * gated * uGain;
    } else if (uMode == 1) {
      // AbsDiff: pure #000000 static background for OLED
      vec3 delayed = sampleLayer(uDelayLayer, srcUv);
      color = max(abs(curr - delayed) - vec3(uThreshold), 0.0) * uGain;
    } else if (uMode == 3) {
      // RGB-Motion: Posy difference against per-channel delayed RGB composite
      vec3 rgbDelayed = vec3(
        sampleLayer(uRgbLayers.x, srcUv).r,
        sampleLayer(uRgbLayers.y, srcUv).g,
        sampleLayer(uRgbLayers.z, srcUv).b
      );
      vec3 rawDiff = curr - rgbDelayed;
      vec3 gated = sign(rawDiff) * max(abs(rawDiff) - vec3(uThreshold), 0.0);
      color = vec3(0.5) + 0.5 * gated * uGain;
    } else {
      // Freeze: Posy signed difference against pinned reference texture
      vec3 frozen = texture(uFreezeTex, srcUv).rgb;
      vec3 rawDiff = curr - frozen;
      vec3 gated = sign(rawDiff) * max(abs(rawDiff) - vec3(uThreshold), 0.0);
      color = vec3(0.5) + 0.5 * gated * uGain;
    }
  }

  color = clamp(color, 0.0, 1.0);

  if (uGrayscale == 1) {
    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = vec3(luma);
  }

  if (uTrailDecay > 0.001) {
    vec3 prev = texture(uPrevTrailTex, vUv).rgb;
    if (uMode == 1) {
      color = max(color, prev * uTrailDecay);
    } else if (uMode == 2) {
      color = mix(color, prev, uTrailDecay * 0.85);
    } else {
      vec3 currDev = color - vec3(0.5);
      vec3 prevDev = (prev - vec3(0.5)) * uTrailDecay;
      vec3 dominant = mix(prevDev, currDev, step(abs(prevDev), abs(currDev)));
      color = clamp(vec3(0.5) + dominant, 0.0, 1.0);
    }
  }

  fragColor = vec4(color, 1.0);
}
`;

export const PRESENT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2DArray uFrames;
uniform int uCurrLayer;
uniform sampler2D uTrailTex;
uniform float uSplitPos;
uniform vec2 uResolution;

void main() {
  if (uSplitPos >= 0.999) {
    vec2 srcUv = vec2(vUv.x, 1.0 - vUv.y);
    fragColor = vec4(texture(uFrames, vec3(srcUv, float(uCurrLayer))).rgb, 1.0);
    return;
  }

  if (uSplitPos > 0.001) {
    float splitPx = floor(uSplitPos * uResolution.x) + 0.5;
    if (abs(gl_FragCoord.x - splitPx) <= 0.5) {
      fragColor = vec4(74.0 / 255.0, 74.0 / 255.0, 85.0 / 255.0, 1.0);
      return;
    }
    if (vUv.x < uSplitPos) {
      vec2 srcUv = vec2(vUv.x, 1.0 - vUv.y);
      fragColor = vec4(texture(uFrames, vec3(srcUv, float(uCurrLayer))).rgb, 1.0);
      return;
    }
  }

  fragColor = vec4(texture(uTrailTex, vUv).rgb, 1.0);
}
`;
