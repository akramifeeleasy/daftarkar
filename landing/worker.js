export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "www.daftarekareman.ir") {
      url.protocol = "https:";
      url.hostname = "daftarekareman.ir";
      return Response.redirect(url.toString(), 301);
    }
    return env.ASSETS.fetch(request);
  },
};
