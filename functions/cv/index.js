import {serveUi} from '../_lib.js';
export const onRequestGet = ({env,request,waitUntil}) => serveUi(env,'CV_URL','/api/cv',request,{waitUntil});
