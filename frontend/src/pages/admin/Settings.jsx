import React, { useEffect, useState } from "react";
import {
  auth,
  getIdTokenResult,
  onAuthStateChanged,
} from "../../services/firebase.js";
import PortalLayout from "../../components/PortalLayout.jsx";
import Spinner from "../../components/Spinner.jsx";

export default function AdminSettings() {
  const [account, setAccount] = useState(null);

  useEffect(() => {
    let isMounted = true;
    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        if (!user) {
          window.location.replace("/login");
          return;
        }
        try {
          const tokenResult = await getIdTokenResult(user, true);
          if (tokenResult.claims.role !== "admin") {
            window.location.replace("/login?notice=unconfigured");
            return;
          }
          if (!isMounted) return;
          setAccount({
            email: user.email,
            name: user.displayName?.trim() || "Admin",
          });
        } catch (error) {
          console.error("Admin authentication check failed:", error);
          window.location.replace("/login");
        }
      },
      (error) => {
        console.error("Admin authentication check failed:", error);
        window.location.replace("/login");
      },
    );

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  return (
    <PortalLayout
      role="admin"
      title="Settings"
      description="Account details for your administrator session."
    >
      {account ? (
        <section className="dashboard-card" style={{ maxWidth: 480 }}>
          <h3>Account</h3>
          <p>
            <strong>Name:</strong> {account.name}
          </p>
          <p>
            <strong>Email:</strong> {account.email}
          </p>
          <p style={{ marginTop: "1rem", color: "var(--color-muted)" }}>
            More settings (notifications, school year configuration, branding)
            are not available yet.
          </p>
        </section>
      ) : (
        <Spinner inline label="Loading account details..." />
      )}
    </PortalLayout>
  );
}
