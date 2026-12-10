import type {
  CharacterGenerationRequest,
  SemanticColorSpec,
  Stage0MapKey,
} from './contracts.js';

/**
 * 12-color flat semantic segmentation palette used by Stage 0 part_seg
 * and consumed by the auto-planner & Z-order DAG solver.
 */
export const NB3_SEMANTIC_PALETTE: SemanticColorSpec[] = [
  { id: 'bg', hex: '#000000', rgb: [0, 0, 0] },
  { id: 'back_hair', hex: '#0033CC', rgb: [0, 51, 204] },
  { id: 'front_hair', hex: '#00EEFF', rgb: [0, 238, 255] },
  { id: 'headwear', hex: '#FFEE00', rgb: [255, 238, 0] },
  { id: 'accessories', hex: '#FF2222', rgb: [255, 34, 34] },
  { id: 'face', hex: '#FFCC99', rgb: [255, 204, 153] },
  { id: 'neck_chest', hex: '#FF44AA', rgb: [255, 68, 170] },
  { id: 'sleeves_outer', hex: '#00DD44', rgb: [0, 221, 68] },
  { id: 'arms_hands', hex: '#FF7700', rgb: [255, 119, 0] },
  { id: 'topwear', hex: '#DD00EE', rgb: [221, 0, 238] },
  { id: 'waist_belt', hex: '#DDDDDD', rgb: [221, 221, 221] },
  { id: 'lower_garment', hex: '#7722FF', rgb: [119, 34, 255] },
];

const STYLE_DESC: Record<CharacterGenerationRequest['stylePreset'], string> = {
  'cel-anime':
    'crisp commercial Japanese VTuber anime cel-shading, clean dark-indigo lineart, luminous multi-layered eyes, vibrant harmonious colors',
  'painterly-anime':
    'refined semi-painterly modern gacha illustration style, delicate brushwork, rich subtle lighting and fabric folds, clean crisp silhouette',
  'chibi-vtuber':
    'expressive cute high-detail 3.5-head VTuber character art, large glossy eyes, crisp clean outlines, lively proportions',
  'cyber-stylized':
    'sleek futuristic techwear anime character design, crisp cel shading with subtle neon accents and clean mechanical details',
  custom: 'high-craft 2D character illustration with crisp clean edges and consistent lighting',
};

export function buildCharacterMasterPrompt(req: CharacterGenerationRequest): string {
  const styleDesc = STYLE_DESC[req.stylePreset] || STYLE_DESC['cel-anime'];
  const baseMode = req.referenceImageDataUrl
    ? req.refinementInstruction
      ? `Refine the provided character portrait strictly following this instruction: "${req.refinementInstruction}". Keep the character identity, framing, and symmetrical front Live2D pose consistent.`
      : `Transform the provided reference image into a clean, Live2D-ready front-facing 2D anime VTuber portrait preserving the subject's defining identity, hair, glasses/accessories, and vibe. Additional prompt: "${req.prompt}".`
    : `Create a brand-new Live2D-ready front-facing 2D VTuber character portrait based on this concept: "${req.prompt}".`;

  return [
    baseMode,
    `Art style: ${styleDesc}.`,
    'CRITICAL LIVE2D RIGGABILITY RULES:',
    '1. Strictly symmetrical straight-on front view (head level, shoulders square, facing directly at camera) from head to mid-thigh/waist in a relaxed neutral A-pose with arms slightly separated from the torso so sleeves do not fuse into the chest.',
    '2. Calm neutral expression: wide open clear eyes looking directly forward, gentle closed smile, eyebrows clearly visible.',
    '3. Keep hands/arms away from the face and chest (no hands touching chin or crossing over torso).',
    '4. Clean, even studio lighting with ZERO dramatic rim fog, ZERO background props, ZERO text, ZERO watermarks, and 100% pure transparent RGBA background around the full character silhouette.',
    '5. Leave comfortable headroom (~10% margin above hair/ears/ahoge) inside the square 1:1 canvas.',
  ].join('\n');
}

export function buildStage0Prompt(task: Stage0MapKey): string {
  switch (task) {
    case 'depth':
      return (
        'Compute a dense, pixel-aligned camera-space depth map of this 2D character on a pure solid black (#000000) background. ' +
        'Preserve the EXACT silhouette, pixel coordinates, scale, and pose (do NOT shift, crop, or alter any edge). ' +
        'Encode relative camera depth as a smooth monochrome grayscale map: closest foreground surfaces (front bangs, front accessories, front lapels) are brightest white (#FFFFFF); farthest surfaces behind the torso (back hair behind shoulders/body) are darkest gray (#202020). ' +
        'Pay STRICT attention to true 3D occlusion order: hair hanging behind neck, shoulders, or torso MUST be darker than the shoulders and torso in front of it. ' +
        'Output ONLY this single grayscale depth map image.'
      );
    case 'normals':
      return (
        'Predict a dense, pixel-aligned camera-space 3D surface normal map of this 2D character on a pure solid black (#000000) background. ' +
        'Preserve the EXACT silhouette, pixel coordinates, scale, and pose. ' +
        'Use standard OpenGL camera-space RGB normal encoding (flat facing camera = RGB(128,128,255)). ' +
        'Output ONLY this single RGB surface normal map image.'
      );
    case 'clay':
      return (
        'Render a clean, pixel-aligned 3D matte white clay / ambient-occlusion sculpture of this 2D character on a pure solid black (#000000) background. ' +
        'Preserve the EXACT silhouette, pixel coordinates, scale, hair strands, clothing folds, and accessories (do NOT shift or crop). ' +
        'Strip away ALL color, texture, and ink lines; show ONLY smooth matte light-gray/white sculptural 3D geometry with soft top-left studio lighting and crisp ambient occlusion inside every overlap crease (hair over forehead, chin over neck, sleeves over torso, garments over back hair). ' +
        'Output ONLY this single 3D white clay sculpture image.'
      );
    case 'part_seg':
      return (
        'Produce a crisp, pixel-aligned Live2D semantic part segmentation map of this 2D character on a pure solid black (#000000) background. ' +
        'Preserve the EXACT silhouette, pixel coordinates, and fine hair edges (do NOT shift or crop). ' +
        'Fill every visible part with a FLAT, UNIFORM, HIGH-CONTRAST solid RGB color (NO shading, NO gradients, NO outlines) using this EXACT legend (omit categories not present):\n' +
        '- Pure Dark Blue (#0033CC): ALL back hair hanging BEHIND the head, neck, shoulders, sleeves, or torso;\n' +
        '- Bright Cyan (#00EEFF): front hair crown, top hair mass, forehead bangs, and front side cheek locks strictly IN FRONT of face/shoulders;\n' +
        '- Pure Yellow (#FFEE00): headwear & hair ornaments (hairpins, hats, ribbons, cat ears, crowns, clips);\n' +
        '- Pure Red (#FF2222): jewelry & hanging accessories (earrings, glasses, necklaces, chokers, ties, tassels, brooches);\n' +
        '- Warm Peach (#FFCC99): head/face skin, ears, eyes, eyebrows, nose, mouth;\n' +
        '- Hot Pink (#FF44AA): visible neck and upper collar area;\n' +
        '- Bright Green (#00DD44): outer sleeves, jackets, coats, blazers, or wraps over shoulders/arms;\n' +
        '- Vivid Orange (#FF7700): forearms, inner fitted sleeves, wrists, palms, hands, and fingers;\n' +
        '- Bright Magenta (#DD00EE): main upper-torso garment / shirt / blouse / bodice / collar;\n' +
        '- Pure Light Gray (#DDDDDD): waist belt, sash, obi, or corset;\n' +
        '- Deep Purple (#7722FF): lower garment below waist (skirt, pants, shorts).\n' +
        'Output ONLY this single flat color-coded segmentation map image.'
      );
    case 'metalness':
      return (
        'Predict a dense, pixel-aligned PBR metalness and specular reflectance map of this 2D character on a pure solid black (#000000) background. ' +
        'Pure white (#FFFFFF) for metallic hardware, jewelry, glasses frames, clasps; medium gray for satin/silk; pure black (#000000) for matte skin, cloth, and background. ' +
        'Output ONLY this single grayscale map image.'
      );
  }
}

export const NB3_SPLIT_COMMON_HEADER =
  'You are a master Live2D character rigger performing SINGLE-HOP high-fidelity multi-layer decomposition directly from ' +
  'Image 1 (ORIGINAL 2D artwork). Use Image 2 (3D White Clay Sculpture showing 3D volume and overlap creases) ' +
  'and Image 3 (Color-Coded Semantic Part Map) strictly as spatial and occlusion guides.\n' +
  'CRITICAL FIDELITY RULES:\n' +
  '1. Preserve 100% of Image 1 EXACT original pixel coordinates, scale, silhouette, lineart weight, shading, and color palette on every visible pixel (do NOT brighten, flatten, shift, or restyle).\n' +
  '2. Output the EXACT number of SEPARATE full-canvas registered RGBA PNG layer images listed below on pure transparent backgrounds, strictly back-to-front in z-order.\n' +
  '3. Cleanly inpaint ONLY hidden areas occluded behind front parts so head tilt, blinking, and physics sway never expose holes.\n';

export function buildSingleLayerRerollPrompt(
  layerName: string,
  originalTaskPrompt: string,
  userTweakInstruction: string
): string {
  return [
    NB3_SPLIT_COMMON_HEADER,
    `TARGET SINGLE-LAYER RE-EXTRACTION: Re-extract ONLY the single layer "${layerName}" on a pure transparent RGBA background at Image 1's EXACT pixel coordinates.`,
    `Original context: ${originalTaskPrompt}`,
    userTweakInstruction.trim()
      ? `USER TUNING INSTRUCTION (PRIORITY): ${userTweakInstruction.trim()}`
      : 'Ensure crisp alpha edges, zero background halo, and clean inpainting under occluded borders.',
    'Output ONLY 1 clean full-canvas transparent RGBA PNG image for this layer.',
  ].join('\n');
}
