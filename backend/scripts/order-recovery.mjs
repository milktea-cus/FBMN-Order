import {startOrderRuntime} from './order-runtime-boot.mjs';
startOrderRuntime('recovery').catch(()=>{console.error('FBMN_ORDER_RUNTIME_REFUSED');process.exitCode=1;});
