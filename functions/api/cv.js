import {proxy} from '../_lib.js';
export const onRequestPost = ({env,request}) => proxy(env,'CV_URL',['submitCV'],request);
