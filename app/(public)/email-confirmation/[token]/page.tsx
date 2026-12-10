import EmailConfirmationForm from "./email-confirmation-form";
import { useParams } from "react-router-dom";
import { AuthLayout } from "@core/components/auth-layout";

export default function EmailConfirmationPage() {
  const { token } = useParams<{ token: string }>();

  return (
    <AuthLayout activeStep={1}>
      <EmailConfirmationForm token={token || ""} />
    </AuthLayout>
  );
}
