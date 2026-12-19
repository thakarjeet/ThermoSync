import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "./api.js";
import {
  clearLegacyResidentData, clearUserSession, getUserSession, saveUserSession, sessionCredential
} from "./session.js";
import ResidentApp from "./ResidentApp.jsx";
import Gate from "./screens/user/Gate.jsx";
import Onboarding from "./screens/user/Onboarding.jsx";

export default function UserApp({ onSwitchRole }) {
  const [session, setSession] = useState(getUserSession);
  const [status, setStatus] = useState(null);
  const [location, setLocation] = useState(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [forceOnboarding, setForceOnboarding] = useState(() =>
    window.location.hash.endsWith("/onboarding")
  );

  const refresh = useCallback(async (activeSession) => {
    setLoading(true);
    setError("");
    try {
      const currentStatus = await apiRequest("/api/status");
      setStatus(currentStatus);
      if (activeSession?.token) {
        try {
          const result = await apiRequest("/api/me", {
            token: sessionCredential(activeSession)
          });
          setLocation(result.location || null);
          setNeedsOnboarding(Boolean(result.onboardingRequired));
          saveUserSession(activeSession);
        } catch (requestError) {
          if (requestError.status !== 401) throw requestError;
          clearUserSession();
          setSession(null);
          setLocation(null);
          setNeedsOnboarding(true);
        }
      } else {
        setLocation(null);
        setNeedsOnboarding(true);
      }
    } catch (requestError) {
      setError(requestError.message || "ThermoSync couldn't be reached.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh(session);
  }, [session?.token, refresh]);

  useEffect(() => {
    clearLegacyResidentData();
  }, []);

  useEffect(() => {
    const syncOnboardingRoute = () => {
      setForceOnboarding(window.location.hash.endsWith("/onboarding"));
    };
    window.addEventListener("hashchange", syncOnboardingRoute);
    return () => window.removeEventListener("hashchange", syncOnboardingRoute);
  }, []);

  async function completeOnboarding(nextSession) {
    const result = await apiRequest("/api/me", {
      token: sessionCredential(nextSession)
    });
    saveUserSession(nextSession);
    setSession(nextSession);
    setLocation(result.location || null);
    setNeedsOnboarding(Boolean(result.onboardingRequired));
    setForceOnboarding(false);
    window.location.hash = "#/user/book";
  }

  if (loading) {
    return (
      <main className="role-screen">
        <p className="sub" role="status">Connecting to ThermoSync…</p>
      </main>
    );
  }

  if (status && !status.ready) {
    return <Gate error={error} onRetry={() => refresh(session)} onSwitchRole={onSwitchRole} />;
  }

  if (error) {
    return <Gate error={error} onRetry={() => refresh(session)} onSwitchRole={onSwitchRole} />;
  }

  if (session?.token && !needsOnboarding && !forceOnboarding) {
    return <ResidentApp session={session} location={location} status={status} onSwitchRole={onSwitchRole} />;
  }

  return (
    <Onboarding
      session={session}
      location={location}
      onComplete={completeOnboarding}
      onSwitchRole={onSwitchRole}
    />
  );
}
