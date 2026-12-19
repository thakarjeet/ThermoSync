import { useEffect, useState } from "react";
import OrganizerApp from "./OrganizerApp.jsx";
import RoleChooser from "./screens/RoleChooser.jsx";
import UserApp from "./UserApp.jsx";
import { getRole, setRole } from "./session.js";

function routeFromHash() {
  const hash = window.location.hash.slice(1);
  if (hash.startsWith("/organizer/")) {
    return hash.endsWith("/setup") ? "organizer-setup" : "organizer-insights";
  }
  if (hash.startsWith("/user/")) return "user";
  if (getRole() === "organizer") return "organizer-insights";
  if (getRole() === "user") return "user";
  return "chooser";
}

export default function App() {
  const [route, setRoute] = useState(routeFromHash);

  useEffect(() => {
    const syncRoute = () => {
      const next = routeFromHash();
      if (next.startsWith("organizer-")) setRole("organizer");
      else if (next === "user") setRole("user");
      setRoute(next);
    };
    window.addEventListener("hashchange", syncRoute);
    return () => window.removeEventListener("hashchange", syncRoute);
  }, []);

  function chooseRole(role) {
    setRole(role);
    const next = role === "organizer" ? "organizer-insights" : "user";
    setRoute(next);
    window.location.hash = role === "organizer" ? "#/organizer/login" : "#/user/book";
  }

  function switchRole() {
    setRole(null);
    setRoute("chooser");
    window.location.hash = "#/";
  }

  if (route === "chooser") return <RoleChooser onChoose={chooseRole} />;
  if (route.startsWith("organizer-")) {
    return <OrganizerApp key="organizer" route={route} onSwitchRole={switchRole} />;
  }
  return <UserApp key="user" onSwitchRole={switchRole} />;
}
