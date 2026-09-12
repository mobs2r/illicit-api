// Original, deliberately skinless SVG silhouettes. Rules come from chess.js.
const paths={
 p:'M25 13a7 7 0 1 0 14 0a7 7 0 1 0-14 0M27 22h10l-2 19h5v5H24v-5h5Z',
 r:'M20 8h7v7h5V8h5v7h5V8h7v16l-6 5 1 17H25l1-17-6-5Z',
 n:'M23 46l1-12 15-9-7-6-10 8-6-6L29 7l14 3 7 16-5 20ZM34 15h3',
 b:'M32 6q-15 13-9 23l6 7-5 10h20l-6-10 6-7Q50 19 32 6ZM33 14l-7 10',
 q:'M17 17l8 5 7-13 7 13 9-5-5 26H22ZM15 14a3 3 0 1 0 6 0a3 3 0 1 0-6 0M29 7a3 3 0 1 0 6 0a3 3 0 1 0-6 0M46 14a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
 k:'M29 5h6v7h6v6h-6v6q15-9 14 5l-7 15H23l-7-15q-1-14 13-5v-6h-6v-6h6Z'
};
export function pieceSVG(type,color){return `<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><g fill="${color==='w'?'#f8f5ed':'#17191e'}" stroke="${color==='w'?'#34363a':'#dbdfe2'}" stroke-width="1.8" stroke-linejoin="round"><path d="${paths[type]||paths.p}"/><path d="M21 47h23l4 8H17Z"/><path d="M16 56h33v4H16Z"/></g></svg>`;}
