import {serveUi} from '../_lib.js';
export const onRequestGet = ({env,request,waitUntil}) => serveUi(env,'XRAY_URL','/api/xray',request,{waitUntil});
