import React, { useEffect, useState } from "react";
import SwaggerUI from "swagger-ui-react";
import "swagger-ui-react/swagger-ui.css";

import { API_BASE_URL } from "../services/api.js";
import { auth } from "../services/firebase.js";
import Spinner from "../components/Spinner.jsx";

const API_BASE = API_BASE_URL;
const API_ORIGIN = new URL(API_BASE).origin;
const OPENAPI_URL = `${API_BASE}/openapi.json`;

export async function firebaseAuthRequestInterceptor(request) {
  const target = new URL(request.url, API_BASE);
  const isApiPath =
    target.pathname === "/api" || target.pathname.startsWith("/api/");

  if (target.origin !== API_ORIGIN || !isApiPath) return request;

  const headers = request.headers ?? {};
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === "authorization") delete headers[name];
  }

  await auth.authStateReady();
  const user = auth.currentUser;
  if (user) {
    const token = await user.getIdToken();
    if (auth.currentUser?.uid !== user.uid) {
      throw new Error("Your Firebase session changed. Try the request again.");
    }
    headers.Authorization = `Bearer ${token}`;
  }

  request.headers = headers;
  return request;
}

export default function ApiDocs() {
  const [spec, setSpec] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;

    fetch(OPENAPI_URL)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(
            `Could not load the API schema (HTTP ${response.status}).`,
          );
        }
        return response.json();
      })
      .then((openApi) => {
        if (active) {
          setSpec({ ...openApi, servers: [{ url: API_BASE }] });
        }
      })
      .catch((loadError) => {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Could not load the API schema.",
          );
        }
      });

    return () => {
      active = false;
    };
  }, []);

  if (error) return <p role="alert">{error}</p>;
  if (!spec) return <Spinner label="Loading API documentation..." />;

  return (
    <main>
      <SwaggerUI
        spec={spec}
        requestInterceptor={firebaseAuthRequestInterceptor}
        persistAuthorization={false}
      />
    </main>
  );
}
