/**
 * The icon set of the web app (web/js/core/icons.js), as data: 24x24 outline icons drawn with a 1.75 stroke. Names match the
 * web names so both apps speak of the same icon.
 */
export type IconNode = readonly [tag: 'path' | 'rect' | 'circle', attributes: Readonly<Record<string, string>>];

export const ICON_NODES = {
  sparkles: [
    ['path', { d: 'm12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z' }],
    ['path', { d: 'm19 16 .7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16Z' }],
  ],
  inbox: [
    ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }],
    ['path', { d: 'M3 13h5l2 3h4l2-3h5' }],
  ],
  mail: [
    ['rect', { x: '3', y: '5', width: '18', height: '14', rx: '2' }],
    ['path', { d: 'm3 7 9 6 9-6' }],
  ],
  'pen-line': [
    ['path', { d: 'm12 19 7-7 3 3-7 7-4 1 1-4Z' }],
    ['path', { d: 'm18 13 2 2' }],
    ['path', { d: 'M12 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7' }],
  ],
  plus: [['path', { d: 'M12 5v14M5 12h14' }]],
  send: [
    ['path', { d: 'm22 2-7 20-4-9-9-4 20-7Z' }],
    ['path', { d: 'M22 2 11 13' }],
  ],
  star: [['path', { d: 'm12 2 3.1 6.4 7.1 1-5.1 5 .9 7.1-6-3.4-6 3.4 1-7.1-5.2-5 7.1-1L12 2Z' }]],
  archive: [
    ['rect', { x: '3', y: '4', width: '18', height: '4', rx: '1' }],
    ['path', { d: 'M5 8v12h14V8M10 12h4' }],
  ],
  trash: [['path', { d: 'M3 6h18M8 6V4h8v2m3 0-1 15H6L5 6M10 11v6M14 11v6' }]],
  'shield-alert': [
    ['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z' }],
    ['path', { d: 'M12 8v5m0 4h.01' }],
  ],
  calendar: [
    ['rect', { x: '3', y: '5', width: '18', height: '16', rx: '2' }],
    ['path', { d: 'M7 3v4M17 3v4M3 10h18' }],
  ],
  users: [
    ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
    ['circle', { cx: '9', cy: '7', r: '4' }],
    ['path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75' }],
  ],
  settings: [
    ['path', { d: 'M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z' }],
    [
      'path',
      {
        d: 'M19.4 15.4 21 16.6l-2 3.5-1.9-.7a8.4 8.4 0 0 1-2.1 1.2l-.4 2H9.4l-.4-2a8.4 8.4 0 0 1-2.1-1.2l-1.9.7-2-3.5 1.6-1.2a8.3 8.3 0 0 1 0-2.5L3 11.7l2-3.5 1.9.7A8.4 8.4 0 0 1 9 7.7l.4-2h5.2l.4 2a8.4 8.4 0 0 1 2.1 1.2l1.9-.7 2 3.5-1.6 1.2a8.3 8.3 0 0 1 0 2.5Z',
        transform: 'translate(0 -2) scale(.96)',
      },
    ],
  ],
  menu: [['path', { d: 'M4 7h16M4 12h16M4 17h16' }]],
  search: [
    ['circle', { cx: '11', cy: '11', r: '7' }],
    ['path', { d: 'm20 20-4-4' }],
  ],
  bell: [['path', { d: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4' }]],
  sun: [
    ['circle', { cx: '12', cy: '12', r: '4' }],
    [
      'path',
      {
        d: 'M12 2v2M12 20v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42',
      },
    ],
  ],
  moon: [['path', { d: 'M20 15.2A8 8 0 0 1 8.8 4a8 8 0 1 0 11.2 11.2Z' }]],
  'chevron-right': [['path', { d: 'm9 18 6-6-6-6' }]],
  'chevron-left': [['path', { d: 'm15 18-6-6 6-6' }]],
  'chevron-down': [['path', { d: 'm6 9 6 6 6-6' }]],
  paperclip: [
    ['path', { d: 'm20 11.5-8.5 8.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7L8.8 17a2 2 0 0 1-2.8-2.8l8.2-8.2' }],
  ],
  reply: [
    ['path', { d: 'm9 17-6-5 6-5' }],
    ['path', { d: 'M3 12h11a7 7 0 0 1 7 7' }],
  ],
  forward: [
    ['path', { d: 'm15 17 6-5-6-5' }],
    ['path', { d: 'M21 12H10a7 7 0 0 0-7 7' }],
  ],
  more: [
    ['circle', { cx: '5', cy: '12', r: '1' }],
    ['circle', { cx: '12', cy: '12', r: '1' }],
    ['circle', { cx: '19', cy: '12', r: '1' }],
  ],
  sliders: [
    ['path', { d: 'M4 7h9m4 0h3M4 17h3m4 0h9' }],
    ['circle', { cx: '15', cy: '7', r: '2' }],
    ['circle', { cx: '9', cy: '17', r: '2' }],
  ],
  check: [['path', { d: 'm5 12 4 4L19 6' }]],
  'check-circle': [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'm8 12 3 3 5-6' }],
  ],
  clock: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'M12 7v5l3 2' }],
  ],
  user: [
    ['circle', { cx: '12', cy: '8', r: '4' }],
    ['path', { d: 'M4 21a8 8 0 0 1 16 0' }],
  ],
  'log-out': [
    ['path', { d: 'M10 17l5-5-5-5m5 5H3' }],
    ['path', { d: 'M12 3h6a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3h-6' }],
  ],
  lock: [
    ['rect', { x: '4', y: '10', width: '16', height: '12', rx: '2' }],
    ['path', { d: 'M8 10V7a4 4 0 0 1 8 0v3' }],
  ],
  eye: [
    ['path', { d: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z' }],
    ['circle', { cx: '12', cy: '12', r: '3' }],
  ],
  'eye-off': [
    [
      'path',
      {
        d: 'm3 3 18 18M9.9 5.2A10 10 0 0 1 12 5c6 0 10 7 10 7a18 18 0 0 1-3.5 4.3M6.2 6.2C3.5 8.1 2 12 2 12s4 7 10 7c1.5 0 2.9-.4 4.1-1M10 10a3 3 0 0 0 4 4',
      },
    ],
  ],
  'arrow-up-right': [['path', { d: 'M7 17 17 7M7 7h10v10' }]],
  download: [['path', { d: 'M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4' }]],
  bold: [['path', { d: 'M6 4h7a4 4 0 0 1 0 8H6zM6 12h8a4 4 0 0 1 0 8H6z' }]],
  italic: [['path', { d: 'M14 4h6M4 20h6M15 4 9 20' }]],
  underline: [['path', { d: 'M6 3v9a6 6 0 0 0 12 0V3M4 21h16' }]],
  list: [['path', { d: 'M9 6h12M9 12h12M9 18h12M3 6h.01M3 12h.01M3 18h.01' }]],
  link: [
    ['path', { d: 'M10 13a5 5 0 0 0 7 .4l3-3a5 5 0 1 0-7-7l-1.7 1.7' }],
    ['path', { d: 'M14 11a5 5 0 0 0-7-.4l-3 3a5 5 0 1 0 7 7l1.7-1.7' }],
  ],
  smile: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'M8 14s1 2 4 2 4-2 4-2M9 9h.01M15 9h.01' }],
  ],
  image: [
    ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }],
    ['circle', { cx: '8.5', cy: '8.5', r: '1.5' }],
    ['path', { d: 'm21 15-5-5L5 21' }],
  ],
  x: [['path', { d: 'M5 5l14 14M19 5 5 19' }]],
  refresh: [['path', { d: 'M20 11a8 8 0 0 0-14.7-4.4L3 9m0-6v6h6M4 13a8 8 0 0 0 14.7 4.4L21 15m0 6v-6h-6' }]],
  shield: [
    ['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z' }],
    ['path', { d: 'm9 12 2 2 4-4' }],
  ],
  monitor: [
    ['rect', { x: '2', y: '3', width: '20', height: '15', rx: '2' }],
    ['path', { d: 'M8 22h8M12 18v4' }],
  ],
  camera: [
    ['path', { d: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z' }],
    ['circle', { cx: '12', cy: '13', r: '3' }],
  ],
  smartphone: [
    ['rect', { x: '7', y: '2', width: '10', height: '20', rx: '2' }],
    ['path', { d: 'M11 18h2' }],
  ],
  'file-text': [
    ['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 2v6h6M8 13h8M8 17h6' }],
  ],
  'file-sheet': [
    ['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 2v6h6M8 12h8M8 16h8M12 11v9' }],
  ],
  'file-slides': [
    ['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z' }],
    ['path', { d: 'M14 2v6h6' }],
    ['rect', { x: '7.5', y: '11', width: '9', height: '6', rx: '1' }],
  ],
  'at-sign': [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'M16 8v5a2 2 0 1 0 4 0 8 8 0 1 0-4.2 7M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z' }],
  ],
  folder: [['path', { d: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z' }]],
  help: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4M12 17h.01' }],
  ],
  zap: [['path', { d: 'm13 2-9 12h7l-1 8 10-12h-7l0-8Z' }]],
  globe: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20' }],
  ],
  grid: [
    ['rect', { x: '3', y: '3', width: '7', height: '7', rx: '1' }],
    ['rect', { x: '14', y: '3', width: '7', height: '7', rx: '1' }],
    ['rect', { x: '3', y: '14', width: '7', height: '7', rx: '1' }],
    ['rect', { x: '14', y: '14', width: '7', height: '7', rx: '1' }],
  ],
  filter: [['path', { d: 'M3 5h18l-7 8v6l-4 2v-8L3 5Z' }]],
  tag: [
    ['path', { d: 'M3 12V4h8l10 10-8 8L3 12Z' }],
    ['path', { d: 'M7.5 8h.01' }],
  ],
  'folder-plus': [
    ['path', { d: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z' }],
    ['path', { d: 'M12 11v6M9 14h6' }],
  ],
  edit: [
    ['path', { d: 'M4 20h4L19 9l-4-4L4 16v4Z' }],
    ['path', { d: 'm13.5 6.5 4 4' }],
  ],
  copy: [
    ['rect', { x: '9', y: '9', width: '12', height: '12', rx: '2' }],
    ['path', { d: 'M5 15V5a2 2 0 0 1 2-2h10' }],
  ],
  'reply-all': [
    ['path', { d: 'm7 17-5-5 5-5' }],
    ['path', { d: 'm12 17-5-5 5-5' }],
    ['path', { d: 'M22 18v-2a4 4 0 0 0-4-4H7' }],
  ],
  flag: [
    ['path', { d: 'M5 21V4' }],
    ['path', { d: 'M5 4h13l-2.5 4L18 12H5' }],
  ],
  ban: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'm5.6 5.6 12.8 12.8' }],
  ],
  save: [
    ['path', { d: 'M5 3h11l3 3v15H5V3Z' }],
    ['path', { d: 'M8 3v5h7V3M8 21v-7h8v7' }],
  ],
  printer: [
    ['path', { d: 'M6 9V3h12v6M6 18H4v-7h16v7h-2' }],
    ['rect', { x: '6', y: '14', width: '12', height: '7' }],
  ],
  repeat: [
    ['path', { d: 'm17 2 4 4-4 4' }],
    ['path', { d: 'M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4' }],
    ['path', { d: 'M21 13v2a3 3 0 0 1-3 3H3' }],
  ],
  share: [
    ['circle', { cx: '18', cy: '5', r: '3' }],
    ['circle', { cx: '6', cy: '12', r: '3' }],
    ['circle', { cx: '18', cy: '19', r: '3' }],
    ['path', { d: 'm8.6 13.5 6.8 4M15.4 6.5l-6.8 4' }],
  ],
  key: [
    ['circle', { cx: '8', cy: '15', r: '4' }],
    ['path', { d: 'm11 12 9-9M16 7l3 3' }],
  ],
  upload: [['path', { d: 'M12 21V9m-5 5 5-5 5 5M5 3h14' }]],
  'chevron-up': [['path', { d: 'm18 15-6-6-6 6' }]],
  'plus-circle': [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'M12 8v8M8 12h8' }],
  ],
  'check-square': [
    ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }],
    ['path', { d: 'm8 12 3 3 5-6' }],
  ],
  'mail-open': [
    ['path', { d: 'M3 9v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9L12 3 3 9Z' }],
    ['path', { d: 'm3 9 9 6 9-6' }],
  ],
  'bell-off': [['path', { d: 'M8.7 3A6 6 0 0 1 18 8c0 3 .6 4.8 1.2 6M6 8c0 7-3 7-3 9h14M10 21h4M3 3l18 18' }]],
  palette: [
    ['path', { d: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 2-2s-.6-1.6-.6-2.6S14.3 15 16 15h2a3 3 0 0 0 3-3 9 9 0 0 0-9-9Z' }],
    ['path', { d: 'M7.5 11h.01M10.5 7.5h.01M15 8h.01' }],
  ],
  scissors: [
    ['circle', { cx: '6', cy: '6', r: '3' }],
    ['circle', { cx: '6', cy: '18', r: '3' }],
    ['path', { d: 'M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12' }],
  ],
  minimize: [
    ['path', { d: 'M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3' }],
  ],
  'external-link': [['path', { d: 'M14 3h7v7M10 14 21 3M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5' }]],
  rss: [
    ['path', { d: 'M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16' }],
    ['circle', { cx: '5', cy: '19', r: '1' }],
  ],
  'alert-triangle': [
    ['path', { d: 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z' }],
    ['path', { d: 'M12 9v4m0 4h.01' }],
  ],
  loader: [
    ['path', { d: 'M12 3v4m0 10v4M5.6 5.6l2.8 2.8m7.2 7.2 2.8 2.8M3 12h4m10 0h4M5.6 18.4l2.8-2.8m7.2-7.2 2.8-2.8' }],
  ],
  'list-todo': [
    ['rect', { x: '3', y: '5', width: '6', height: '6', rx: '1' }],
    ['path', { d: 'm4 8 1.5 1.5L8 7M13 8h8M13 17h8M5 17h2' }],
  ],
  pin: [
    ['path', { d: 'M12 17v5' }],
    [
      'path',
      {
        d: 'M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1Z',
      },
    ],
  ],
  'map-pin': [
    ['path', { d: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z' }],
    ['circle', { cx: '12', cy: '10', r: '3' }],
  ],
  phone: [
    [
      'path',
      {
        d: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z',
      },
    ],
  ],
  book: [
    ['path', { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5v14Z' }],
    ['path', { d: 'M20 17v4H6.5A2.5 2.5 0 0 1 4 18.5' }],
  ],
  music: [
    ['path', { d: 'M9 18V5l12-2v13' }],
    ['circle', { cx: '6', cy: '18', r: '3' }],
    ['circle', { cx: '18', cy: '16', r: '3' }],
  ],
  film: [
    ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }],
    ['path', { d: 'M7 3v18M17 3v18M3 8h4M17 8h4M3 12h18M3 16h4M17 16h4' }],
  ],
  'zoom-in': [
    ['circle', { cx: '11', cy: '11', r: '7' }],
    ['path', { d: 'm20 20-4-4M11 8v6M8 11h6' }],
  ],
  'zoom-out': [
    ['circle', { cx: '11', cy: '11', r: '7' }],
    ['path', { d: 'm20 20-4-4M8 11h6' }],
  ],
  'shopping-bag': [
    ['path', { d: 'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z' }],
    ['path', { d: 'M3 6h18' }],
    ['path', { d: 'M16 10a4 4 0 0 1-8 0' }],
  ],
  package: [
    ['path', { d: 'm12 2 9 5v10l-9 5-9-5V7l9-5Z' }],
    ['path', { d: 'm3 7 9 5 9-5M12 12v10' }],
  ],
  info: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['path', { d: 'M12 11v5M12 8h.01' }],
  ],
  video: [
    ['rect', { x: '2', y: '6', width: '14', height: '12', rx: '2' }],
    ['path', { d: 'm16 10 6-3v10l-6-3' }],
  ],
} as const satisfies Record<string, readonly IconNode[]>;

export type IconName = keyof typeof ICON_NODES;
