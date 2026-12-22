import { createRoot } from "react-dom/client";
import { CellarSession } from "./CellarSession.tsx";
import { CellarBrowser } from "./CellarBrowser.tsx";
const root = document.querySelector("#root");
const key: unknown = import.meta.env["VITE_CLERK_PUBLISHABLE_KEY"];
if (root !== null)
  createRoot(root).render(
    typeof key === "string" && key !== "" ? (
      <CellarSession publishableKey={key} />
    ) : location.hostname === "127.0.0.1" ? (
      <CellarBrowser />
    ) : (
      <p>Sign-in unavailable.</p>
    ),
  );
