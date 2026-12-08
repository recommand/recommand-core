import { useState } from "react";
import { AuthLayout } from "@core/components/auth-layout";
import SignupForm from "./signup-form";

export default function SignupPage() {
  const [isSignupComplete, setIsSignupComplete] = useState(false);
  return (
    <AuthLayout activeStep={isSignupComplete ? 1 : 0}>
      <SignupForm onSignupComplete={() => setIsSignupComplete(true)} />
    </AuthLayout>
  );
}
