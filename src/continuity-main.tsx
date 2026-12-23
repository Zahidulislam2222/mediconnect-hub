import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import ContinuityApp from "./components/continuity/ContinuityApp";
import "./index.css";
import "./styles/continuity.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter useTransitions={false}>
      <ContinuityApp />
    </BrowserRouter>
  </StrictMode>,
);
