import { startNativeProvider } from "./_ios-provider.js";

export default req => startNativeProvider(req);
export const config = { path: "/api/ios-provider" };
