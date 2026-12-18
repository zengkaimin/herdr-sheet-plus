import {div,image} from 'gpui-kit';
import {h_flex} from 'gpui-base';
import {layoutOptions,shared} from 'herdr';

export const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
const luminance = hex => {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}/i.test(hex)) return 0;
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrastRatio = (a, b) => {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

export function readable(ink, bg, foreground) {
  if (contrastRatio(ink,bg) >= 4.5) return ink;
  for (let step=1;step<=10;step++) {
    const blend = '#' + [1,3,5].map(i => {
      const a=parseInt(ink.slice(i,i+2),16), b=parseInt(foreground.slice(i,i+2),16);
      return Math.round(a+(b-a)*step/10).toString(16).padStart(2,'0');
    }).join('');
    if (contrastRatio(blend,bg) >= 4.5) return blend;
  }
  return foreground;
}
export function markFill(t, color) {
  return /^#[0-9a-f]{6}$/i.test(color) ? color : t[color] ?? t.ansi6;
}
export function projectMark(id, name, t, size=18, fill=null) {
  const mode = layoutOptions().space_marks ?? 'icon';
  const path = mode === 'icon' && shared('space.icons')?.[id];
  const color = fill ?? markFill(t,shared('space.colors')?.[id]);
  const radius = Math.round(size*0.28);
  const tile = h_flex().size(size).flex_none().rounded(radius).items_center().justify_center();
  if (path) return tile.relative().overflow_hidden().bg(t.surface)
    .child(image(path).size(size).rounded(radius))
    .child(div().absolute().inset_0().rounded(radius).border_1().border_color(t.foreground.slice(0,7)+'26'));
  const emoji = EMOJI.exec(name)?.[0];
  if (mode === 'color') return tile.child(emoji ? div().text_size(size-3).child(emoji) : div().size(size*0.58).rounded(3).bg(color));
  const ink = contrastRatio(color,'#ffffff') > contrastRatio(color,'#000000') ? '#ffffff' : '#000000';
  return tile.bg(color).text_size(emoji ? size-4 : size*0.59).font_bold().text_color(ink)
    .child(emoji ?? ([...(name || '?')][0].toUpperCase()));
}
