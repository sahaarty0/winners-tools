import {serveUi} from '../_lib.js';
export const onRequestGet = (ctx) => serveUi(ctx.env,'XRAY_URL','/api/xray',ctx.request,ctx,['/xray-ui.js?v=1']);
