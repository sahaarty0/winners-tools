import {proxy} from '../_lib.js';
export const onRequestPost = ({env,request}) => proxy(env,'XRAY_URL',['runCompanyXRay','startCompanyXRayJob','getCompanyXRayJob','mapBenchmarkTitle'],request);
