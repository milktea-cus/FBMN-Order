import {startOrderRuntime} from './order-runtime-boot.mjs';
startOrderRuntime('business').catch(()=>{console.error('FBMN_ORDER_RUNTIME_REFUSED');process.exitCode=1;});
