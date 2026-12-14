import {serveUi} from '../_lib.js';
export const onRequestGet = (ctx) => serveUi(ctx.env,'CV_URL','/api/cv',ctx.request,ctx);
