import {handleRequest} from "../../../proxy.mjs";

export function onRequest(context) {
  return handleRequest(context.request, context.env);
}
