// Adds the signed-in token to every request sent to the backend.
const API = "http://localhost:8000";
const nativeFetch = window.fetch.bind(window);

window.fetch = (url, options = {}) => {
  if (typeof url === "string" && url.startsWith(API)) {
    const token = localStorage.getItem("token");
    const headers = new Headers(options.headers || {});
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return nativeFetch(url, { ...options, headers });
  }
  return nativeFetch(url, options);
};
