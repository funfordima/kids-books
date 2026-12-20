"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { signOut } from "../lib/backend-client";

export function SignOutButton() {
  const router = useRouter();
  const [status, setStatus] = useState<"idle" | "pending" | "error">("idle");

  const handleSignOut = async () => {
    setStatus("pending");

    if (!(await signOut())) {
      setStatus("error");
      return;
    }

    router.replace("/login");
    // Drops any protected content cached by the router.
    router.refresh();
  };

  return (
    <div>
      <button
        type="button"
        onClick={handleSignOut}
        disabled={status === "pending"}
      >
        {status === "pending" ? "Signing out..." : "Sign out"}
      </button>
      {status === "error" ? (
        <p role="alert">Sign-out could not be completed. Please try again.</p>
      ) : null}
    </div>
  );
}
