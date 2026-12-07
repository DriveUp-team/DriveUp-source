// Development QA only. Product entry retains Kakao/Google/guest.
import ReactDOM from "react-dom/client";
import {
  EmailAuthRoot,
  createEmailAuthClient,
} from "../src/auth/EmailAuthRoot";
import "../src/index.css";
const client = createEmailAuthClient();
ReactDOM.createRoot(document.getElementById("root")!).render(
  <EmailAuthRoot client={client} />,
);
