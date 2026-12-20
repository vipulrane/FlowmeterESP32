import { Amplify } from "aws-amplify";
import {
  confirmSignIn,
  fetchAuthSession,
  signIn,
  signOut
} from "aws-amplify/auth";
import { cognitoUserPoolsTokenProvider } from "aws-amplify/auth/cognito";
import { sessionStorage } from "aws-amplify/utils";

var configured = false;

function configure(config) {
  if (!config || !config.userPoolId || !config.userPoolClientId) {
    throw new Error("Cognito user pool configuration is incomplete.");
  }
  if (configured) return;

  Amplify.configure({
    Auth: {
      Cognito: {
        userPoolId: config.userPoolId,
        userPoolClientId: config.userPoolClientId,
        loginWith: { email: true }
      }
    }
  });
  cognitoUserPoolsTokenProvider.setKeyValueStorage(sessionStorage);
  configured = true;
}

window.AggavantCognitoAuth = {
  configure: configure,
  confirmSignIn: confirmSignIn,
  fetchAuthSession: fetchAuthSession,
  signIn: signIn,
  signOut: signOut
};
