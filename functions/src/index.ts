/* eslint-disable max-len,comma-spacing,key-spacing,object-curly-spacing,space-before-blocks,keyword-spacing,curly,brace-style,semi-spacing,arrow-parens,one-var,indent,operator-linebreak,space-before-function-paren */
import {onRequest} from "firebase-functions/v2/https";
import {setGlobalOptions} from "firebase-functions";
import {defineString} from "firebase-functions/params";
import {initializeApp} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
import {getFirestore} from "firebase-admin/firestore";
import {
  separateEmployee,
  EmployeeSeparationError,
} from "./employee-separation";

import {
  commitAdminDeliveryOverride,
  DeliveryOverrideError,
} from "./admin-delivery-override";
import {
  commitRepSelfDelivery,
  commitQuickInventoryReceipt,
  commitAdminOrderVisibility,
  RepSelfDeliveryError,
} from "./rep-self-delivery";
import {submitDeliveryCorrection,approveDeliveryCorrection,closeDeliveryCorrection,listDeliveryCorrections,DeliveryCorrectionError} from "./delivery-correction";
import {commitSandboxAction,SandboxWorkflowError} from "./sandbox-workflow";
import {commitTrustedCrmFieldVisit,TrustedCrmVisitError} from "./trusted-crm-field-visit";
import {createTrustedCrmAccount,TrustedAccountCreationError} from "./trusted-account-creation";
import {updateTrustedCustomerContacts,updateTrustedLocationContacts,CustomerContactUpdateError} from "./trusted-customer-contact";
import {commitTrustedCrmLead,TrustedCrmLeadError} from "./trusted-crm-lead";
import {saveTrustedCrmContact,TrustedCrmContactError} from "./trusted-crm-contact";
import {accountComments,CrmCommentError} from "./crm-account-comments";
import {saveTrustedCrmDeal,TrustedCrmDealError} from "./trusted-crm-deal";
import {submitTrustedOrderIntake,getTrustedOrderIntake,pageTrustedOrderIntakes,listOwnTrustedOrderIntakes,OrderIntakeError} from "./trusted-order-intake";
import {decideTrustedOrderIntake} from "./trusted-order-intake-review";
import {prepareTrustedApprovedIntake} from "./trusted-order-intake-preparation";
import {registerTrustedHrTemplate,listTrustedHrTemplates,TrustedHrTemplateError} from "./trusted-hr-template";
import {uploadTrustedBlankHrTemplate} from "./trusted-hr-template-upload";
import {assignTrustedHrTemplate,listTrustedHrAssignments,readTrustedHrAssignedTemplate,HrAssignmentError} from "./trusted-hr-template-assignment";
import {archiveTrustedHrSignedOriginal,listTrustedHrSignedOriginals,HrOriginalArchiveError} from "./trusted-hr-signed-original";
import {readTrustedHrOriginal} from "./trusted-hr-original-read";
import {decideTrustedHrOriginalReview} from "./trusted-hr-original-review";
import {submitTrustedHrLeave,TrustedHrLeaveError} from "./trusted-hr-leave-request";
import {commitTrustedLeaveDecision,TrustedLeaveDecisionError} from "./trusted-hr-leave-decision";
import {operateLiveTestProduct,LiveTestProductError} from "./live-test-product";
import {operateLocationPermissionRequest,LocationPermissionRequestError} from "./location-permission-request";

initializeApp();
setGlobalOptions({maxInstances: 10});

const db = getFirestore();
const firebaseWebApiKey = defineString("MOMENTUM_FIREBASE_WEB_API_KEY");

/**
 * Normalize a Momentum username to its canonical lookup form.
 * @param {unknown} value Raw username input.
 * @return {string} Normalized username.
 */
function normalizeUsername(value: unknown): string {
  return typeof value === "string" ?
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 32) :
    "";
}

/**
 * Send a no-cache JSON response.
 * @param {object} response HTTP response object.
 * @param {number} status HTTP status code.
 * @param {*} body JSON response payload.
 */
function json(
  response: {
    status: (code: number) => {
      set: (headers: Record<string, string>) => {
        json: (body: unknown) => unknown;
      };
    };
  },
  status: number,
  body: unknown,
) {
  response.status(status).set({
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  }).json(body);
}

export const usernameSignIn = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "Method not allowed."});
      return;
    }

    const username = normalizeUsername(request.body?.username);
    const password =
      typeof request.body?.password === "string" ? request.body.password : "";

    if (!username || !password) {
      json(response, 401, {
        ok: false,
        message: "Incorrect username or password.",
      });
      return;
    }

    const apiKey = firebaseWebApiKey.value().trim();

    if (!apiKey) {
      json(response, 503, {
        ok: false,
        message: "Username sign-in is not configured.",
      });
      return;
    }

    try {
      const usernameRecord = await db
        .collection("usernames")
        .doc(username)
        .get();

      if (!usernameRecord.exists) {
        json(response, 401, {
          ok: false,
          message: "Incorrect username or password.",
        });
        return;
      }

      const data = usernameRecord.data();
      const email =
        typeof data?.email === "string" ? data.email.trim().toLowerCase() : "";
      const expectedUid =
        typeof data?.uid === "string" ? data.uid.trim() : "";

      if (!email || !expectedUid) {
        json(response, 401, {
          ok: false,
          message: "Incorrect username or password.",
        });
        return;
      }

      const firebaseResponse = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify({
            email,
            password,
            returnSecureToken: true,
          }),
        },
      );

      const payload = await firebaseResponse.json() as {
        localId?: string;
        email?: string;
        idToken?: string;
        refreshToken?: string;
        expiresIn?: string;
        error?: {message?: string};
      };

      if (
        !firebaseResponse.ok ||
        !payload.localId ||
        payload.localId !== expectedUid ||
        !payload.idToken ||
        !payload.refreshToken
      ) {
        json(response, 401, {
          ok: false,
          message: "Incorrect username or password.",
        });
        return;
      }

      json(response, 200, {
        ok: true,
        uid: payload.localId,
        email: payload.email ?? email,
        idToken: payload.idToken,
        refreshToken: payload.refreshToken,
        expiresIn: payload.expiresIn ?? "3600",
      });
    } catch (error) {
      console.error("usernameSignIn failed", error);

      json(response, 500, {
        ok: false,
        message: "Sign-in is temporarily unavailable.",
      });
    }
  },
);

/**
 * Mask an e-mail address before returning it to a signed-out caller.
 * @param {string} email E-mail address to mask.
 * @return {string} Masked e-mail address.
 */
function maskEmail(email: string): string {
  const value = email.trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at < 1) {
    return "***";
  }

  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const dot = domain.lastIndexOf(".");
  const maskedDomain =
    dot > 0 ? `${domain[0]}***${domain.slice(dot)}` : "***";

  return `${local[0]}***@${maskedDomain}`;
}

export const usernamePasswordReset = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "Method not allowed."});
      return;
    }

    const username = normalizeUsername(request.body?.username);

    if (!username) {
      json(response, 200, {ok: true});
      return;
    }

    const apiKey = firebaseWebApiKey.value().trim();

    if (!apiKey) {
      json(response, 503, {
        ok: false,
        message: "Password recovery is not configured.",
      });
      return;
    }

    try {
      const usernameRecord = await db
        .collection("usernames")
        .doc(username)
        .get();

      if (!usernameRecord.exists) {
        json(response, 200, {ok: true});
        return;
      }

      const data = usernameRecord.data();
      const email =
        typeof data?.email === "string" ?
          data.email.trim().toLowerCase() :
          "";

      if (!email) {
        json(response, 200, {ok: true});
        return;
      }

      const resetResponse = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify({
            requestType: "PASSWORD_RESET",
            email,
          }),
        },
      );

      if (!resetResponse.ok) {
        console.error(
          "usernamePasswordReset upstream failure",
          resetResponse.status,
        );

        json(response, 502, {
          ok: false,
          message: "Password recovery is temporarily unavailable.",
        });
        return;
      }

      json(response, 200, {
        ok: true,
        maskedEmail: maskEmail(email),
      });
    } catch (error) {
      console.error("usernamePasswordReset failed", error);

      json(response, 500, {
        ok: false,
        message: "Password recovery is temporarily unavailable.",
      });
    }
  },
);

export const usernameReminder = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "Method not allowed."});
      return;
    }

    const email =
      typeof request.body?.email === "string" ?
        request.body.email.trim().toLowerCase() :
        "";

    if (!email || !email.includes("@")) {
      json(response, 200, {ok: true});
      return;
    }

    try {
      const accessQuery = await db
        .collection("userAccess")
        .where("email", "==", email)
        .limit(1)
        .get();

      if (!accessQuery.empty) {
        const accessDocument = accessQuery.docs[0];
        const data = accessDocument.data();
        const username =
          typeof data.username === "string" ? data.username : "";

        await db
          .collection("usernameReminders")
          .doc(accessDocument.id)
          .set(
            {
              uid: accessDocument.id,
              email,
              username,
              requestedAt: new Date().toISOString(),
              resolved: false,
            },
            {merge: true},
          );
      }

      json(response, 200, {ok: true});
    } catch (error) {
      console.error("usernameReminder failed", error);

      json(response, 500, {
        ok: false,
        message: "Account recovery is temporarily unavailable.",
      });
    }
  },
);


// === MOMENTUM EMPLOYEE PROVISIONING ===

const USER_ACCESS = "userAccess";
const EMPLOYEE_DIRECTORY = "employeeDirectory";

const PROVISIONABLE_TEAMS: Record<string, string> = {
  "Sales Manager": "Sales",
  "Sales Representative": "Sales",
  "Brand Ambassador": "Sales",
  "Operations": "Operations",
  "Warehouse": "Operations",
  "Delivery Driver": "Operations",
  "Marketing": "Marketing",
};

type ProvisioningStage =
  "authentication" |
  "authorization" |
  "request" |
  "firebase-auth" |
  "firestore-access" |
  "service";

type ProvisionProfile = {
  name: string;
  firstName: string;
  initials: string;
  title: string;
  role: string;
  team: string;
  managerId?: string;
  accent: string;
  username: string;
  phone?: string;
};

type ProvisionRequest = {
  email: string;
  temporaryPassword: string;
  profile: ProvisionProfile;
};

const textValue = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

const usernameProblem = (value: string): string | null => {
  const normalized = normalizeUsername(value);

  if (!normalized) {
    return "Enter a username.";
  }

  if (normalized.length < 2) {
    return "Usernames must be at least 2 characters.";
  }

  if (!/^[a-z][a-z0-9]{1,31}$/.test(normalized)) {
    return "Usernames must start with a letter and contain only " +
      "letters and numbers.";
  }

  if (normalized !== value.trim().toLowerCase()) {
    return "Usernames are lowercase letters and numbers only.";
  }

  return null;
};

const temporaryPasswordProblem = (password: string): string | null => {
  if (password.length < 10) {
    return "Temporary password must be at least 10 characters.";
  }

  if (
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password) ||
    !/\d/.test(password)
  ) {
    return "Temporary password needs upper-case, lower-case, and a digit.";
  }

  return null;
};

const provisioningFailure = (
  response: Parameters<typeof json>[0],
  stage: ProvisioningStage,
  message: string,
  status: number,
) => {
  json(response, status, {
    ok: false,
    stage,
    message,
  });
};

const validateProvisionRequest = (
  input: unknown,
): {ok: true; value: ProvisionRequest} |
   {ok: false; message: string} => {
  if (!input || typeof input !== "object") {
    return {ok: false, message: "Malformed provisioning request."};
  }

  const raw = input as Record<string, unknown>;
  const email = textValue(raw.email).toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return {ok: false, message: "Enter a valid work e-mail address."};
  }

  const temporaryPassword =
    typeof raw.temporaryPassword === "string" ?
      raw.temporaryPassword :
      "";

  const passwordIssue = temporaryPasswordProblem(temporaryPassword);
  if (passwordIssue) {
    return {ok: false, message: passwordIssue};
  }

  if (!raw.profile || typeof raw.profile !== "object") {
    return {ok: false, message: "The employee profile is missing."};
  }

  const profile = raw.profile as Record<string, unknown>;
  const name = textValue(profile.name);

  if (name.length < 2) {
    return {ok: false, message: "Enter the employee's legal name."};
  }

  const role = textValue(profile.role);
  const team = textValue(profile.team);

  if (
    !Object.prototype.hasOwnProperty.call(PROVISIONABLE_TEAMS, role)
  ) {
    return {
      ok: false,
      message:
        "That role cannot be provisioned here. Administrator access " +
          "is granted separately.",
    };
  }

  if (team !== PROVISIONABLE_TEAMS[role]) {
    return {
      ok: false,
      message: `A ${role} must be on the ${PROVISIONABLE_TEAMS[role]} team.`,
    };
  }

  const usernameRaw = textValue(profile.username);
  const usernameIssue = usernameProblem(usernameRaw);

  if (usernameIssue) {
    return {ok: false, message: usernameIssue};
  }

  const username = normalizeUsername(usernameRaw);
  const parts = name.split(/\s+/).filter(Boolean);
  const firstName = textValue(profile.firstName) || parts[0] || name;

  const initials =
    (
      textValue(profile.initials) ||
      (
        parts.length > 1 ?
          `${parts[0][0]}${parts[parts.length - 1]?.[0] ?? ""}` :
          name.slice(0, 2)
      )
    ).toUpperCase();

  const title = textValue(profile.title) || role;
  const managerId = textValue(profile.managerId) || undefined;
  const phone = textValue(profile.phone) || undefined;

  const rawAccent = textValue(profile.accent);
  const accent =
    /^#[0-9a-fA-F]{6}$/.test(rawAccent) ? rawAccent : "#53657d";

  return {
    ok: true,
    value: {
      email,
      temporaryPassword,
      profile: {
        name,
        firstName,
        initials,
        title,
        role,
        team,
        managerId,
        accent,
        username,
        phone,
      },
    },
  };
};

type AuthorizationRequest = {
  headers: {
    authorization?: string;
  };
};

const requireAdministrator = async (
  request: AuthorizationRequest,
): Promise<{uid: string} | {
  stage: ProvisioningStage;
  message: string;
  status: number;
}> => {
  const authorization = request.headers.authorization ?? "";
  const token =
    authorization.startsWith("Bearer ") ?
      authorization.slice("Bearer ".length).trim() :
      "";

  if (!token) {
    return {
      stage: "authentication",
      message: "Sign in as an Administrator first.",
      status: 401,
    };
  }

  let uid = "";

  try {
    const decoded = await getAuth().verifyIdToken(token, true);
    uid = decoded.uid;
  } catch {
    return {
      stage: "authentication",
      message: "Your session has expired. Sign in again.",
      status: 401,
    };
  }

  try {
    const access = await db.collection(USER_ACCESS).doc(uid).get();
    const data = access.data();

    if (
      !access.exists ||
      data?.role !== "Administrator" ||
      data?.accountState !== "Active"
    ) {
      return {
        stage: "authorization",
        message:
          "Only an active Administrator can provision employee accounts.",
        status: 403,
      };
    }
  } catch {
    return {
      stage: "service",
      message: "Could not verify your access record. Try again.",
      status: 502,
    };
  }

  return {uid};
};

export const updateAccountEmail = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "Method not allowed."});
      return;
    }

    const authorization = request.headers.authorization ?? "";
    const token = authorization.startsWith("Bearer ") ?
      authorization.slice("Bearer ".length).trim() :
      "";

    if (!token) {
      json(response, 401, {ok: false, message: "Sign in first."});
      return;
    }

    const uid = textValue(request.body?.uid);
    const email = textValue(request.body?.email).toLowerCase();
    if (!uid || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      json(response, 400, {
        ok: false,
        message: "Enter a valid e-mail address.",
      });
      return;
    }

    let decoded: Awaited<
      ReturnType<ReturnType<typeof getAuth>["verifyIdToken"]>
    >;
    try {
      decoded = await getAuth().verifyIdToken(token, true);
    } catch {
      json(response, 401, {
        ok: false,
        message: "Your session has expired. Sign in again.",
      });
      return;
    }

    try {
      const callerAccess = await db
        .collection(USER_ACCESS)
        .doc(decoded.uid)
        .get();
      const callerData = callerAccess.data() ?? {};
      const callerIsAdministrator = callerAccess.exists &&
        callerData.role === "Administrator" &&
        callerData.accountState === "Active";
      const selfChange = decoded.uid === uid;

      if (!selfChange && !callerIsAdministrator) {
        json(response, 403, {
          ok: false,
          message: "Only an Administrator can change another employee's " +
            "sign-in e-mail.",
        });
        return;
      }
      if (selfChange && callerData.accountState !== "Active") {
        json(response, 403, {
          ok: false,
          message: "This account is not active.",
        });
        return;
      }
      if (selfChange && !callerIsAdministrator) {
        const authTime =
          typeof decoded.auth_time === "number" ? decoded.auth_time : 0;
        const ageSeconds = Math.floor(Date.now() / 1000) - authTime;
        if (!authTime || ageSeconds > 10 * 60) {
          json(response, 401, {
            ok: false,
            message: "For security, recently sign in again before changing " +
              "your sign-in e-mail.",
          });
          return;
        }
      }

      const accessRef = db.collection(USER_ACCESS).doc(uid);
      const directoryRef = db.collection(EMPLOYEE_DIRECTORY).doc(uid);
      const [targetAuth, targetAccess, targetDirectory] = await Promise.all([
        getAuth().getUser(uid),
        accessRef.get(),
        directoryRef.get(),
      ]);
      if (!targetAccess.exists || !targetDirectory.exists) {
        json(response, 404, {
          ok: false,
          message: "That Momentum account could not be found.",
        });
        return;
      }

      const previousEmail = textValue(targetAuth.email).toLowerCase();
      if (!previousEmail) {
        json(response, 409, {
          ok: false,
          message: "The Firebase identity has no e-mail address to replace.",
        });
        return;
      }
      if (previousEmail === email) {
        json(response, 200, {ok: true, uid, email, previousEmail});
        return;
      }

      try {
        const duplicate = await getAuth().getUserByEmail(email);
        if (duplicate.uid !== uid) {
          json(response, 409, {
            ok: false,
            message: "That e-mail address already belongs to another " +
              "Momentum account.",
          });
          return;
        }
      } catch (error) {
        const code =
          typeof error === "object" &&
          error !== null &&
          "code" in error ? String(error.code) : "";
        if (code !== "auth/user-not-found") throw error;
      }

      const accessData = targetAccess.data() ?? {};
      const directoryData = targetDirectory.data() ?? {};
      const username = normalizeUsername(
        accessData.username ?? directoryData.username,
      );
      const history = Array.isArray(accessData.emailChangeHistory) ?
        accessData.emailChangeHistory.slice(-24) :
        [];
      const at = new Date().toISOString();
      const changeEvent = {
        previousEmail,
        email,
        changedAt: at,
        changedBy: decoded.uid,
        source: selfChange ? "Self-service" : "Administrator",
      };

      await getAuth().updateUser(uid, {
        email,
        emailVerified: false,
      });

      try {
        await db.runTransaction(async (transaction) => {
          let usernameRef = null;
          if (username) {
            usernameRef = db.collection("usernames").doc(username);
            const usernameRecord = await transaction.get(usernameRef);
            const indexedUid = usernameRecord.exists ?
              textValue(usernameRecord.data()?.uid) :
              "";
            if (indexedUid && indexedUid !== uid) {
              throw new Error("MOMENTUM_USERNAME_INDEX_COLLISION");
            }
          }

          transaction.set(accessRef, {
            email,
            emailChangedAt: at,
            emailChangedBy: decoded.uid,
            emailChangeHistory: [...history, changeEvent],
            updatedAt: at,
            updatedBy: decoded.uid,
          }, {merge: true});
          transaction.set(
            directoryRef,
            {email, updatedAt: at},
            {merge: true},
          );
          if (usernameRef) {
            transaction.set(usernameRef, {
              uid,
              email,
              updatedAt: at,
              updatedBy: decoded.uid,
            }, {merge: true});
          }
        });
      } catch (error) {
        let rollbackSucceeded = true;
        try {
          await getAuth().updateUser(uid, {
            email: previousEmail,
            emailVerified: targetAuth.emailVerified,
          });
        } catch (rollbackError) {
          rollbackSucceeded = false;
          console.error(
            "updateAccountEmail rollback failed",
            rollbackError,
          );
        }
        console.error(
          "updateAccountEmail Firestore coordination failed",
          error,
        );
        json(response, 502, {
          ok: false,
          message: rollbackSucceeded ?
            "The e-mail change could not be saved. The original sign-in " +
              "e-mail was restored." :
            "The e-mail change hit a synchronization error. An " +
              "Administrator must review Firebase Authentication and the " +
              "employee directory before another change is attempted.",
        });
        return;
      }

      await stampMeta(["employeeDirectory"]);
      json(response, 200, {ok: true, uid, email, previousEmail});
    } catch (error) {
      console.error("updateAccountEmail failed", error);
      json(response, 500, {
        ok: false,
        message: "The e-mail address could not be changed. Try again.",
      });
    }
  },
);

const stampMeta = async (keys: string[]) => {
  const stamp =
    `${new Date().toISOString()}#${crypto.randomUUID().slice(0, 6)}`;

  const versions = Object.fromEntries(keys.map((key) => [key, stamp]));

  await db
    .collection("platform")
    .doc("meta")
    .set(
      {versions},
      {
        mergeFields: keys.map(
          (key) => `versions.${key}`,
        ),
      },
    )
    .catch(() => undefined);
};

export const provisionEmployee = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      provisioningFailure(
        response,
        "request",
        "This endpoint only accepts POST.",
        405,
      );
      return;
    }

    const caller = await requireAdministrator(request);

    if ("stage" in caller) {
      provisioningFailure(
        response,
        caller.stage,
        caller.message,
        caller.status,
      );
      return;
    }

    const validated = validateProvisionRequest(request.body);

    if (!validated.ok) {
      provisioningFailure(
        response,
        "request",
        validated.message,
        400,
      );
      return;
    }

    const {email, temporaryPassword, profile} = validated.value;
    const usernameRef = db.collection("usernames").doc(profile.username);

    try {
      const usernameRecord = await usernameRef.get();

      if (
        usernameRecord.exists &&
        usernameRecord.data()?.email !== email
      ) {
        provisioningFailure(
          response,
          "request",
          `The username ${profile.username} is already taken.`,
          409,
        );
        return;
      }
    } catch {
      provisioningFailure(
        response,
        "service",
        "Could not verify username availability. Try again.",
        502,
      );
      return;
    }

    let uid = "";
    let outcome:
      "created" |
      "recovered" |
      "already-provisioned" = "created";

    try {
      let existing = null;

      try {
        existing = await getAuth().getUserByEmail(email);
      } catch (error) {
        const code =
          typeof error === "object" &&
          error !== null &&
          "code" in error ?
            String(error.code) :
            "";

        if (code !== "auth/user-not-found") {
          throw error;
        }
      }

      if (!existing) {
        const created = await getAuth().createUser({
          email,
          password: temporaryPassword,
          emailVerified: false,
          disabled: false,
        });

        uid = created.uid;
        outcome = "created";
      } else {
        uid = existing.uid;

        const access = await db
          .collection(USER_ACCESS)
          .doc(uid)
          .get();

        if (access.exists) {
          const accessData = access.data() ?? {};
          const currentUsername =
            normalizeUsername(accessData.username);

          if (
            textValue(accessData.email).toLowerCase() !== email
          ) {
            provisioningFailure(
              response,
              "firebase-auth",
              "That work e-mail is already linked to a different " +
              "Momentum account.",
              409,
            );
            return;
          }

          if (
            currentUsername &&
            currentUsername !== profile.username
          ) {
            provisioningFailure(
              response,
              "request",
              `That account already uses the username ${currentUsername}.`,
              409,
            );
            return;
          }

          if (currentUsername === profile.username) {
            json(response, 200, {
              ok: true,
              uid,
              email,
              outcome: "already-provisioned",
            });
            return;
          }
        }

        if (existing.disabled) {
          provisioningFailure(
            response,
            "firebase-auth",
            "An existing Firebase identity for that e-mail is disabled.",
            409,
          );
          return;
        }

        await getAuth().updateUser(uid, {
          password: temporaryPassword,
        });

        outcome = "recovered";
      }
    } catch (error) {
      console.error("provisionEmployee auth failed", error);

      provisioningFailure(
        response,
        "firebase-auth",
        "Firebase Authentication could not create or recover the " +
          "employee identity.",
        502,
      );
      return;
    }

    const at = new Date().toISOString();

    const usernameCollisionMarker =
      "MOMENTUM_USERNAME_INDEX_COLLISION";

    try {
      await db.runTransaction(async (transaction) => {
        const usernameRecord =
          await transaction.get(usernameRef);

        if (usernameRecord.exists) {
          const indexedUid =
            textValue(usernameRecord.data()?.uid);

          if (indexedUid !== uid) {
            throw new Error(usernameCollisionMarker);
          }
        }

        transaction.set(
          db.collection(USER_ACCESS).doc(uid),
          {
            email,
            username: profile.username,
            role: profile.role,
            team: profile.team,
            managerId: profile.managerId ?? null,
            managedTeams: [],
            accountState: "Password change required",
            updatedAt: at,
            updatedBy: caller.uid,
          },
        );

        transaction.set(
          db.collection(EMPLOYEE_DIRECTORY).doc(uid),
          {
            name: profile.name,
            firstName: profile.firstName,
            email,
            username: profile.username,
            initials: profile.initials,
            title: profile.title,
            role: profile.role,
            team: profile.team,
            managerId: profile.managerId ?? null,
            managedTeams: [],
            accountIds: [],
            phone: profile.phone ?? null,
            accent: profile.accent,
            updatedAt: at,
          },
        );

        transaction.set(
          db
            .collection("userDomains")
            .doc(uid)
            .collection("identity")
            .doc("records"),
          {
            items: [{
              id: `access-${uid}`,
              userId: uid,
              state: "Password change required",
              source: "Direct hire",
              provisionedBy: caller.uid,
              provisionedAt: at,
            }],
          },
        );

        transaction.set(
          usernameRef,
          {
            uid,
            email,
            updatedAt: at,
            updatedBy: caller.uid,
          },
        );
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === usernameCollisionMarker
      ) {
        provisioningFailure(
          response,
          "request",
          `The username ${profile.username} is already taken.`,
          409,
        );
        return;
      }

      console.error("provisionEmployee firestore failed", error);

      provisioningFailure(
        response,
        "firestore-access",
        "The Firebase identity was created but its Momentum access " +
          "records were rejected. Reopen this hire in the provisioning " +
          "queue to finish it.",
        502,
      );
      return;
    }

    await stampMeta([
      "employeeDirectory",
      `userDomains_${uid}_identity_records`,
    ]);

    json(response, 200, {
      ok: true,
      uid,
      email,
      outcome,
    });
  },
);

export const provisioningStatus = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      provisioningFailure(
        response,
        "request",
        "This endpoint only accepts POST.",
        405,
      );
      return;
    }

    const caller = await requireAdministrator(request);

    if ("stage" in caller) {
      provisioningFailure(
        response,
        caller.stage,
        caller.message,
        caller.status,
      );
      return;
    }

    const email = textValue(request.body?.email).toLowerCase();

    if (!email.includes("@")) {
      provisioningFailure(
        response,
        "request",
        "Enter a valid work e-mail address.",
        400,
      );
      return;
    }

    try {
      let existing = null;

      try {
        existing = await getAuth().getUserByEmail(email);
      } catch (error) {
        const code =
          typeof error === "object" &&
          error !== null &&
          "code" in error ?
            String(error.code) :
            "";

        if (code !== "auth/user-not-found") {
          throw error;
        }
      }

      if (!existing) {
        json(response, 200, {
          ok: true,
          email,
          authIdentityExists: false,
          accessRecordExists: false,
          recoverable: false,
        });
        return;
      }

      const access = await db
        .collection(USER_ACCESS)
        .doc(existing.uid)
        .get();

      json(response, 200, {
        ok: true,
        email,
        uid: existing.uid,
        authIdentityExists: true,
        accessRecordExists: access.exists,
        recoverable: !access.exists && !existing.disabled,
      });
    } catch (error) {
      console.error("provisioningStatus failed", error);

      provisioningFailure(
        response,
        "service",
        "Could not read the provisioning status. Try again.",
        502,
      );
    }
  },
);

export const deleteEmployee = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      provisioningFailure(
        response,
        "request",
        "This endpoint only accepts POST.",
        405,
      );
      return;
    }

    const caller = await requireAdministrator(request);

    if ("stage" in caller) {
      provisioningFailure(
        response,
        caller.stage,
        caller.message,
        caller.status,
      );
      return;
    }

    const uid = textValue(request.body?.uid);

    if (!uid) {
      provisioningFailure(
        response,
        "request",
        "Choose an account to delete.",
        400,
      );
      return;
    }

    if (uid === caller.uid) {
      provisioningFailure(
        response,
        "request",
        "You cannot delete your own Administrator account.",
        400,
      );
      return;
    }

    try {
      const accessRef = db.collection(USER_ACCESS).doc(uid);
      const directoryRef = db.collection(EMPLOYEE_DIRECTORY).doc(uid);

      const [access, directory] = await Promise.all([
        accessRef.get(),
        directoryRef.get(),
      ]);

      const accessData = access.data() ?? {};
      const directoryData = directory.data() ?? {};

      if (!access.exists || accessData.role === "Administrator" ||
          !["Password change required", "Onboarding"].includes(
            textValue(accessData.accountState))) {
        json(response, 409, {
          ok: false,
          message: "Use employee offboarding to preserve work history.",
        });
        return;
      }

      const email =
        textValue(accessData.email) ||
        textValue(directoryData.email);

      const username =
        normalizeUsername(
          accessData.username ?? directoryData.username,
        );

      let authIdentityDeleted = true;

      try {
        await getAuth().deleteUser(uid);
      } catch (error) {
        const code =
          typeof error === "object" &&
          error !== null &&
          "code" in error ?
            String(error.code) :
            "";

        if (code === "auth/user-not-found") {
          authIdentityDeleted = false;
        } else {
          throw error;
        }
      }

      const batch = db.batch();
      batch.delete(accessRef);
      batch.delete(directoryRef);

      if (username) {
        const usernameRef =
          db.collection("usernames").doc(username);
        const usernameSnapshot = await usernameRef.get();
        const indexedUid =
          textValue(usernameSnapshot.data()?.uid);

        if (usernameSnapshot.exists && indexedUid === uid) {
          batch.delete(usernameRef);
        } else if (usernameSnapshot.exists) {
          console.warn(
            "Username index ownership mismatch during employee deletion",
            {
              username,
              targetUid: uid,
              indexedUid,
            },
          );
        }
      }

      await batch.commit();

      await db.recursiveDelete(
        db.collection("userDomains").doc(uid),
      );

      await stampMeta([
        "employeeDirectory",
        `userDomains_${uid}_identity_records`,
      ]);

      json(response, 200, {
        ok: true,
        uid,
        email,
        authIdentityDeleted,
        documentsDeleted: username ? 3 : 2,
      });
    } catch (error) {
      console.error("deleteEmployee failed", error);

      provisioningFailure(
        response,
        "service",
        "The account could not be fully deleted. Check Firebase " +
          "Authentication before retrying.",
        502,
      );
    }
  },
);

/**
 * Administrator-only employee offboarding. This preserves the employee
 * directory and historical sales, while revoking present assignments.
 */
export const separateEmployeeAccess = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "POST required."});
      return;
    }
    const caller = await requireAdministrator(request);
    if ("stage" in caller) {
      json(response, caller.status, {
        ok: false,
        message: caller.message,
      });
      return;
    }
    const uid = textValue(request.body?.uid);
    const confirmation = textValue(request.body?.confirmUid);
    const reason = textValue(request.body?.reason);
    if (!uid || uid !== confirmation || reason.length < 5) {
      json(response, 400, {
        ok: false,
        message: "Confirm the exact employee and supply an internal reason.",
      });
      return;
    }
    try {
      const result = await separateEmployee(caller.uid, uid, reason);
      json(response, 200, {ok: true, ...result});
    } catch (error) {
      console.error("separateEmployeeAccess failed", error);
      if (error instanceof EmployeeSeparationError) {
        json(response, error.status, {
          ok: false,
          message: error.message,
        });
      } else {
        json(response, 502, {
          ok: false,
          message: "Offboarding needs Administrator review. " +
            "Verify both Firestore access and Firebase Auth.",
        });
      }
    }
  },
);

/** Record an authorized off-route delivery in the existing ledgers. */
export const adminDeliveryOverride = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "Method not allowed."});
      return;
    }
    const caller = await requireAdministrator(request);
    if ("stage" in caller) {
      json(response, caller.status, {
        ok: false,
        message: caller.message,
      });
      return;
    }
    try {
      const result = await commitAdminDeliveryOverride(
        caller.uid,
        request.body,
      );
      json(response, 200, {ok: true, ...result});
    } catch (error) {
      if (error instanceof DeliveryOverrideError) {
        json(response, error.status, {
          ok: false,
          message: error.message,
        });
        return;
      }
      console.error("adminDeliveryOverride failed", error);
      json(response, 502, {
        ok: false,
        message: "The override was not saved. No delivery should be assumed.",
      });
    }
  },
);

/** Rep self-delivery uses trusted server-only ledger writes. */
export const repSelfDelivery = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "POST required."});
      return;
    }
    const authorization = request.headers.authorization ?? "";
    const token = authorization.startsWith("Bearer ") ?
      authorization.slice(7).trim() : "";
    if (!token) {
      json(response, 401, {ok: false, message: "Sign in first."});
      return;
    }
    let actor = "";
    try {
      actor = (await getAuth().verifyIdToken(token, true)).uid;
    } catch {
      json(response, 401, {
        ok: false,
        message: "Session expired. Sign in again.",
      });
      return;
    }
    try {
      const result = await commitRepSelfDelivery(actor, request.body);
      json(response, 200, {ok: true, ...result});
    } catch (error) {
      if (error instanceof RepSelfDeliveryError) {
        json(response, error.status, {ok: false, message: error.message});
        return;
      }
      console.error("repSelfDelivery failed", error);
      json(response, 502, {
        ok: false,
        message: "Self-delivery could not be confirmed. " +
          "Reopen the order and verify its saved state before retrying.",
      });
    }
  },
);

/** Verified administrator warehouse receipt. */
export const quickInventoryReceipt = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "POST required."});
      return;
    }
    const authorization = request.headers.authorization ?? "";
    const token = authorization.startsWith("Bearer ") ?
      authorization.slice(7).trim() : "";
    if (!token) {
      json(response, 401, {ok: false, message: "Sign in first."});
      return;
    }
    let actor = "";
    try {
      actor = (await getAuth().verifyIdToken(token, true)).uid;
    } catch {
      json(response, 401, {
        ok: false,
        message: "Session expired. Sign in again.",
      });
      return;
    }
    try {
      const result = await commitQuickInventoryReceipt(actor, request.body);
      json(response, 200, {ok: true, ...result});
    } catch (error) {
      if (error instanceof RepSelfDeliveryError) {
        json(response, error.status, {ok: false, message: error.message});
        return;
      }
      console.error("quickInventoryReceipt failed", error);
      json(response, 502, {
        ok: false,
        message: "Inventory receipt could not be confirmed. " +
          "Check the lot register before retrying.",
      });
    }
  },
);

/** Audited order visibility, without changing order status. */
export const adminOrderVisibility = onRequest(
  {
    cors: true,
    region: "us-central1",
  },
  async (request, response) => {
    if (request.method !== "POST") {
      json(response, 405, {ok: false, message: "POST required."});
      return;
    }
    const authorization = request.headers.authorization ?? "";
    const token = authorization.startsWith("Bearer ") ?
      authorization.slice(7).trim() : "";
    if (!token) {
      json(response, 401, {ok: false, message: "Sign in first."});
      return;
    }
    let actor = "";
    try {
      actor = (await getAuth().verifyIdToken(token, true)).uid;
    } catch {
      json(response, 401, {
        ok: false,
        message: "Session expired. Sign in again.",
      });
      return;
    }
    try {
      const result = await commitAdminOrderVisibility(actor, request.body);
      json(response, 200, {ok: true, ...result});
    } catch (error) {
      if (error instanceof RepSelfDeliveryError) {
        json(response, error.status, {ok: false, message: error.message});
        return;
      }
      console.error("adminOrderVisibility failed", error);
      json(response, 502, {
        ok: false,
        message: "Order visibility could not be confirmed. " +
          "Refresh the order register before retrying.",
      });
    }
  },
);

/** Proposed delivered-order correction only; no inventory or invoice mutation. */
export const submitDeliveredOrderCorrection=onRequest({
  cors:true,region:"us-central1",
},async (request,response)=>{
  if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await submitDeliveryCorrection(actor,request.body);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof DeliveryCorrectionError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("submitDeliveredOrderCorrection failed",error);
    json(response,502,{ok:false,message:"Correction was not submitted. Verify the order before retry."});
  }
});

/** Another active Administrator reviews and applies a committed revision. */
export const approveDeliveredOrderCorrection=onRequest({
  cors:true,region:"us-central1",
},async (request,response)=>{
  if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await approveDeliveryCorrection(actor,request.body);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof DeliveryCorrectionError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("approveDeliveredOrderCorrection failed",error);
    json(response,502,{ok:false,message:"Correction was not applied. Check its saved state before retry."});
  }
});

/** Read only a selected order's newest correction records. */
export const listDeliveredOrderCorrections=onRequest({
  cors:true,region:"us-central1",
},async(request,response)=>{
  if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await listDeliveryCorrections(actor,request.body);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof DeliveryCorrectionError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("listDeliveredOrderCorrections failed",error);
    json(response,502,{ok:false,message:"Correction history could not be loaded."});
  }
});

/** Close a pending correction, preserving the history and releasing its order lock. */
export const closeDeliveredOrderCorrection=onRequest({
  cors:true,region:"us-central1",
},async(request,response)=>{
  if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await closeDeliveryCorrection(actor,request.body);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof DeliveryCorrectionError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("closeDeliveredOrderCorrection failed",error);
    json(response,502,{ok:false,message:"Correction remains pending. Refresh before retrying."});
  }
});

/** Employee-controlled geolocation recovery request. Administrator cannot remotely prompt GPS. */
export const locationPermissionRequestWorkflow=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
  if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await operateLocationPermissionRequest(actor,request.body);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof LocationPermissionRequestError){json(response,error.status,{ok:false,message:error.message});return;}
    console.error("locationPermissionRequestWorkflow failed",error);
    json(response,502,{ok:false,message:"Permission request was not confirmed. Refresh and retry."});
  }
});

/** Create a live internal QA SKU or advance a zero-dollar test order.
 * Server writes only virtual QA stock and the real order status shard. */
export const liveTestProductWorkflow=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
  if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await operateLiveTestProduct(actor,request.body);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof LiveTestProductError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("liveTestProductWorkflow failed",error);
    json(response,502,{ok:false,message:"QA workflow not confirmed. Reload before retrying."});
  }
});

/** Run a wholly separated test SKU, stock, order or delivery operation. */
export const sandboxWorkflow=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
  if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await commitSandboxAction(actor,request.body);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof SandboxWorkflowError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("sandboxWorkflow failed",error);
    json(response,502,{ok:false,message:"Sandbox action was not committed. Refresh before retrying."});
  }
});

/** Authenticated leave submission: the server owns status, actor and timestamp. */
export const submitHrLeaveRequest=onRequest({
  cors:true,region:"us-central1",
},async(request,response)=>{
  if(request.method!=="POST"){
    json(response,405,{ok:false,message:"POST required."});return;
  }
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?
    authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const receipt=await submitTrustedHrLeave(actor,request.body?.request,
      request.body?.requestId);
    json(response,200,{ok:true,...receipt});
  }catch(error){
    if(error instanceof TrustedHrLeaveError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("submitHrLeaveRequest failed",error);
    json(response,502,{ok:false,message:
      "Leave save not confirmed. Check request history before retrying."});
  }
});

/** Authenticated manager time-off decision. PTO is deducted at most once in a
 * transaction, with original employee request and decision provenance retained.
 */
export const decideHrLeaveRequest=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
  if(request.method!=="POST"){
    json(response,405,{ok:false,message:"POST required."});return;
  }
  if(!request.body||typeof request.body!=="object"||
    Object.keys(request.body).some(k=>!["decision","requestId"].includes(k))){
    json(response,400,{ok:false,message:"Invalid decision envelope."});return;
  }
  const auth=request.headers.authorization??"";
  const token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await commitTrustedLeaveDecision(actor,request.body.decision,request.body.requestId);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof TrustedLeaveDecisionError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("decideHrLeaveRequest failed",error);
    json(response,503,{ok:false,message:"Leave decision not confirmed. Review the original record before retrying."});
  }
});

/** Transactional Prospect creation: no tax, credit or pricing approvals. */
/** Connected customer account setup writes only nonbinding billing/AP contacts.
 * Tax IDs, signed legal status, payment terms, financial postings and account
 * ownership are expressly excluded; server verifies active employee and wholly owned or managed group scope.
 */
export const updateCustomerContacts=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){
  json(response,405,{ok:false,message:"POST required."});return;
 }
 const body=request.body;
 if(!body||typeof body!=="object"||Array.isArray(body)||
  Object.keys(body).some(key=>!["update","locationUpdate","requestId"].includes(key))||
  (("update" in body)===("locationUpdate" in body))){
  json(response,400,{ok:false,message:"Invalid connected contact request."});return;
 }
 const authorization=request.headers.authorization??"";
 const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  const receipt="locationUpdate" in body?await updateTrustedLocationContacts(actor,body.locationUpdate,body.requestId):
    await updateTrustedCustomerContacts(actor,body.update,body.requestId);
  json(response,200,{ok:true,...receipt});
 }catch(error){
  if(error instanceof CustomerContactUpdateError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("updateCustomerContacts failed",error);
  json(response,503,{ok:false,message:
   "Connected contact save unconfirmed. Check the source before retrying."});
 }
});

export const createCrmAccount=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
  if(request.method!=="POST"){
    json(response,405,{ok:false,message:"POST required."});return;
  }
  const body=request.body;
  if(!body||typeof body!=="object"||Array.isArray(body)||
    Object.keys(body).some(key=>!["account","requestId"].includes(key))){
    json(response,400,{ok:false,message:"Invalid account envelope."});return;
  }
  const auth=request.headers.authorization??"";
  const token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const receipt=await createTrustedCrmAccount(actor,body.account,body.requestId);
    json(response,200,{ok:true,...receipt});
  }catch(error){
    if(error instanceof TrustedAccountCreationError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("createCrmAccount failed",error);
    json(response,503,{ok:false,message:
      "Account save unconfirmed. Check the source before retrying with the same request."});
  }
});

/** Upload blank HR PDFs with a trusted Admin Storage writer, no client Storage POST.
 * A successful upload is not a signature, completed W-9, or I-9 examination.
 */
export const uploadHrBlankTemplate=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const input=request.body;
 if(!input||typeof input!=="object"||Array.isArray(input)||
  Object.keys(input).some(k=>!["upload","requestId"].includes(k))){
  json(response,400,{ok:false,message:"Invalid HR blank-upload request."});return;
 }
 const authorization=request.headers.authorization??"";
 const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  const receipt=await uploadTrustedBlankHrTemplate(actor,input.upload,input.requestId);
  json(response,200,{ok:true,...receipt});
 }catch(error){
  if(error instanceof TrustedHrTemplateError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("uploadHrBlankTemplate failed",error);
  json(response,503,{ok:false,message:"Blank PDF upload not confirmed. Retry the same request ID."});
 }
});

/** Register/read administrator-uploaded *blank* HR PDFs. Never an e-sign API. */
export const hrFormTemplateLibrary=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const input=request.body;
 if(!input||typeof input!=="object"||Array.isArray(input)||
  Object.keys(input).some(k=>!["action","template","requestId"].includes(k))||
  !["Register","List"].includes(input.action)){
  json(response,400,{ok:false,message:"Invalid HR template request."});return;
 }
 const authorization=request.headers.authorization??"";
 const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  if(input.action==="List"){
   const records=await listTrustedHrTemplates(actor);
   json(response,200,{ok:true,records,limit:40});return;
  }
  const receipt=await registerTrustedHrTemplate(actor,input.template,input.requestId);
  json(response,200,{ok:true,...receipt});
 }catch(error){
  if(error instanceof TrustedHrTemplateError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("hrFormTemplateLibrary failed",error);
  json(response,503,{ok:false,message:"HR template status unconfirmed. Check the private archive before retrying."});
 }
});

/** Archive completed HR PDFs as immutable, pending-review originals only.
 * A PDF upload is never evidence of an authorized e-sign ceremony, I-9 Section 2,
 * or completed tax compliance. Neither browser nor server can assert that here.
 */
/** Assigned source PDFs are delivered only over authenticated no-cache responses. */
export const hrTemplateAssignmentApi=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const body=request.body;
 if(!body||typeof body!=="object"||Array.isArray(body)||
  Object.keys(body).some(k=>!["action","assignment","requestId","employeeUid","assignmentId"].includes(k))||
  !["Assign","List","Download"].includes(body.action)){
  json(response,400,{ok:false,message:"Invalid HR assignment request."});return;
 }
 const auth=request.headers.authorization??"";
 const token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  if(body.action==="Assign"){
   if(Object.keys(body).some(k=>!["action","assignment","requestId"].includes(k)))
    throw new HrAssignmentError(400,"Invalid assignment envelope.");
   const result=await assignTrustedHrTemplate(actor,body.assignment,body.requestId);
   json(response,200,{ok:true,...result});return;
  }
  if(body.action==="List"){
   if(Object.keys(body).some(k=>!["action","employeeUid"].includes(k)))
    throw new HrAssignmentError(400,"Invalid assignment list envelope.");
   const records=await listTrustedHrAssignments(actor,body.employeeUid);
   json(response,200,{ok:true,records});return;
  }
  if(Object.keys(body).some(k=>!["action","assignmentId"].includes(k)))
   throw new HrAssignmentError(400,"Invalid assigned PDF request.");
  const file=await readTrustedHrAssignedTemplate(actor,body.assignmentId);
  json(response,200,{ok:true,...file});
 }catch(error){
  if(error instanceof HrAssignmentError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("hrTemplateAssignmentApi unavailable",error);
  json(response,503,{ok:false,message:"HR assignment source unavailable."});
 }
});

export const hrSignedOriginalArchive=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const body=request.body;
 if(!body||typeof body!=="object"||Array.isArray(body)||
  Object.keys(body).some(k=>!["action","original","requestId","employeeUid","recordId","artifact","review"].includes(k))||
  !["Archive","List","Read","Review"].includes(body.action)){
  json(response,400,{ok:false,message:"Invalid HR original archive request."});return;
 }
 if(body.action==="Archive"&&body.employeeUid!==undefined){
  json(response,400,{ok:false,message:"Worker identity must be inside the archived document request."});return;
 }
 if(body.action==="Review"&&Object.keys(body).some(k=>!["action","review","requestId"].includes(k))){
  json(response,400,{ok:false,message:"Invalid original review envelope."});return;
 }
 if(body.action==="Read"&&Object.keys(body).some(k=>!["action","recordId","artifact"].includes(k))){
  json(response,400,{ok:false,message:"Invalid private original read envelope."});return;
 }
 if(body.action==="List"&&(body.original!==undefined||body.requestId!==undefined)){
  json(response,400,{ok:false,message:"Invalid HR original list envelope."});return;
 }
 const authorization=request.headers.authorization??"";
 const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  if(body.action==="List"){
   const records=await listTrustedHrSignedOriginals(actor,body.employeeUid);
   json(response,200,{ok:true,records});return;
  }
  if(body.action==="Read"){
   const file=await readTrustedHrOriginal(actor,{recordId:body.recordId,artifact:body.artifact});
   response.setHeader("Cache-Control","no-store, private");
   json(response,200,{ok:true,...file});return;
  }
  if(body.action==="Review"){
   const result=await decideTrustedHrOriginalReview(actor,body.review,body.requestId);
   json(response,200,{ok:true,...result});return;
  }
  const receipt=await archiveTrustedHrSignedOriginal(actor,body.original,body.requestId);
  json(response,200,{ok:true,...receipt});
 }catch(error){
  if(error instanceof HrOriginalArchiveError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("hrSignedOriginalArchive unavailable",error);
  json(response,503,{ok:false,message:
   "HR source archive unconfirmed. Preserve the SAME request ID and retry."});
 }
});

/** Server-owned lead stage progression and management handoff. */
export const changeCrmLead=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
  if(request.method!=="POST"){
    json(response,405,{ok:false,message:"POST required."});return;
  }
  const body=request.body;
  if(!body||typeof body!=="object"||Array.isArray(body)||
    Object.keys(body).some(key=>!["intent","requestId"].includes(key))){
    json(response,400,{ok:false,message:"Invalid CRM request envelope."});return;
  }
  const auth=request.headers.authorization??"";
  const token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const receipt=await commitTrustedCrmLead(actor,body.intent,body.requestId);
    json(response,200,{ok:true,...receipt});
  }catch(error){
    if(error instanceof TrustedCrmLeadError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("changeCrmLead failed",error);
    json(response,503,{ok:false,message:
      "Lead change unconfirmed. Review account history before retrying with the same request."});
  }
});

/** Nonbinding commercial intake: writes no order, price, inventory, commission or payment. */
export const submitOrderIntake=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const payload=request.body;
 if(!payload||typeof payload!=="object"||Array.isArray(payload)||
  Object.keys(payload).some(k=>!["draft","requestId"].includes(k))){
  json(response,400,{ok:false,message:"Invalid intake envelope."});return;
 }
 const auth=request.headers.authorization??"";
 const token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  const receipt=await submitTrustedOrderIntake(actor,payload.draft,payload.requestId);
  json(response,200,{ok:true,...receipt});
 }catch(error){
  if(error instanceof OrderIntakeError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("submitOrderIntake failed",error);
  json(response,503,{ok:false,message:"Intake not confirmed. Check the source before retrying with the same request ID."});
 }
});

/** Admin-only bounded queue or own receipt inspection, never payment or order approval. */
export const reviewOrderIntake=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const payload=request.body;
 if(!payload||typeof payload!=="object"||Array.isArray(payload)||
  Object.keys(payload).some(k=>!["intakeId","cursor","mine"].includes(k))){
  json(response,400,{ok:false,message:"Invalid review request."});return;
 }
 const auth=request.headers.authorization??"";
 const token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  if(payload.mine===true){
   if(payload.intakeId||payload.cursor){json(response,400,{ok:false,message:"Choose one request lookup mode."});return;}
   const records=await listOwnTrustedOrderIntakes(actor);
   json(response,200,{ok:true,records});
  }else if(payload.intakeId){
   const record=await getTrustedOrderIntake(actor,payload.intakeId);
   json(response,200,{ok:true,record});
  }else{
   const page=await pageTrustedOrderIntakes(actor,payload.cursor);
   json(response,200,{ok:true,...page});
  }
 }catch(error){
  if(error instanceof OrderIntakeError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("reviewOrderIntake failed",error);
  json(response,503,{ok:false,message:"Intake register temporarily unavailable. Do not infer no orders."});
 }
});

/** Administrator-only commercial review decision; no payment or stock posting. */
export const decideOrderIntake=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const payload=request.body;
 if(!payload||typeof payload!=="object"||Array.isArray(payload)||
  Object.keys(payload).some(k=>!["decision","requestId","pricing"].includes(k))){
  json(response,400,{ok:false,message:"Invalid review request."});return;
 }
 const authorization=request.headers.authorization??"";
 const token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  const receipt=await decideTrustedOrderIntake(actor,payload.decision,payload.requestId,payload.pricing);
  json(response,200,{ok:true,...receipt});
 }catch(error){
  if(error instanceof OrderIntakeError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("decideOrderIntake failed",error);
  json(response,503,{ok:false,message:"Review not confirmed. Reload source before retrying."});
 }
});

/** Prepare or recover exactly one linked order and internal draft invoice. */
export const prepareApprovedOrderIntake=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const payload=request.body;
 if(!payload||typeof payload!=="object"||Array.isArray(payload)||
   Object.keys(payload).some(k=>!["intakeId","pricing"].includes(k))){
  json(response,400,{ok:false,message:"Invalid order preparation request."});return;
 }
 const token=(request.headers.authorization??"").replace(/^Bearer /,"");
 let actor:string;
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Sign in again."});return;}
 try{
  const result=await prepareTrustedApprovedIntake(actor,payload.intakeId,payload.pricing);
  json(response,200,{ok:true,...result});
 }catch(error){
  if(error instanceof OrderIntakeError){json(response,error.status,{ok:false,message:error.message});return;}
  console.error("Approved intake preparation failed",error);
  json(response,503,{ok:false,message:"Order preparation unconfirmed. Check Orders before retrying."});
 }
});

/** Store one physical field visit and optional sample in a single server transaction.
 * Caller cannot submit actor identity, event timestamps, finance or inventory data.
 */
export const recordCrmFieldVisit=onRequest({
  cors:true,region:"us-central1",
},async(request,response)=>{
  if(request.method!=="POST"){
    json(response,405,{ok:false,message:"POST required."});return;
  }
  const authorization=request.headers.authorization??"";
  const token=authorization.startsWith("Bearer ")?
    authorization.slice(7).trim():"";
  if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
  let actor="";
  try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
  catch{json(response,401,{ok:false,message:"Session expired."});return;}
  try{
    const result=await commitTrustedCrmFieldVisit(
      actor,request.body?.visit,request.body?.requestId);
    json(response,200,{ok:true,...result});
  }catch(error){
    if(error instanceof TrustedCrmVisitError){
      json(response,error.status,{ok:false,message:error.message});return;
    }
    console.error("recordCrmFieldVisit failed",error);
    json(response,502,{ok:false,message:
      "Visit save not confirmed. Refresh the record before retrying."});
  }
});


/** Authenticated contact creation and revision-checked editing; no browser-side ledger writes. */
export const saveCrmContact=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const body=request.body;
 if(!body||typeof body!=="object"||Array.isArray(body)||
   Object.keys(body).some(key=>!["intent","requestId"].includes(key))){
  json(response,400,{ok:false,message:"Invalid CRM contact envelope."});return;
 }
 const auth=request.headers.authorization??"";
 const token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  const result=await saveTrustedCrmContact(actor,body.intent,body.requestId);
  json(response,200,{ok:true,...result});
 }catch(error){
  if(error instanceof TrustedCrmContactError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("saveCrmContact failed",error);
  json(response,503,{ok:false,message:"Contact save unconfirmed. Check CRM before retrying with the same request ID."});
 }
});


/** Revocation-checked CRM opportunity write endpoint; no financial effects. */
export const saveCrmDeal=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const body=request.body;
 if(!body||typeof body!=="object"||Array.isArray(body)||
   Object.keys(body).some(k=>!["intent","requestId"].includes(k))){
  json(response,400,{ok:false,message:"Invalid opportunity request."});return;
 }
 const header=request.headers.authorization??"";
 const token=header.startsWith("Bearer ")?header.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{
  const result=await saveTrustedCrmDeal(actor,body.intent,body.requestId);
  json(response,200,{ok:true,...result});
 }catch(error){
  if(error instanceof TrustedCrmDealError){
   json(response,error.status,{ok:false,message:error.message});return;
  }
  console.error("saveCrmDeal failed",error);
  json(response,503,{ok:false,message:"Opportunity save unconfirmed. Check the source before retrying."});
 }
});

export {
  captureOrderNotifications,
  captureDeliveryNotifications,
  captureDeliveryOverrideNotifications,
  capturePaymentNotifications,
  captureInvoiceNotifications,
} from "./notification-observer";
export {
  deliverApprovedNotification,
  receiveResendWebhook,
} from "./resend-transport";
export {sundayWeeklyReportReminders} from "./weekly-email-scheduler";
export {workforceMidnightAndRouteRetention} from "./workforce-retention";
export {
  queueSignedInvoiceOnDelivery,
  queueInvoiceOnAdminDeliveryOverride,
  retrySignedInvoiceWhenInvoiceReady,
  retrySignedInvoiceWhenCustomerUpdated,
  retrySignedInvoiceWhenBillingPatchUpdated,
  queueAmendedInvoiceOnCorrection,
} from "./delivery-invoice-email";

export {
  emailApprovedOrders,
  emailReturnedOrders,
  emailReturnedWorkspaceOrders,
  emailOrdersOutForDelivery,
  emailPaymentTransitions,
  emailRefundSettlements,
} from "./commercial-email-producers";
export {customerCommerceSnapshot} from "./customer-commerce-read";
// R62: authenticated, scoped support cases. Production activation requires
// real-user staging acceptance and explicit release authorization.
export {supportCasesApi} from "./support-case-service";
export {
  sendProgramPricingWarnings,
  sendInventoryReorderWarnings,
} from "./scheduled-commercial-emails";

// Read, explicit re-clock and acknowledgment are separately deployed Firebase endpoints.
// The one-minute automatic clock-out scheduler is intentionally NOT enabled here:
// changing paid time requires a separate approved policy and server-side acceptance.
export {salesCRMClockStatus} from "./sales-inactivity";

// B workstream: verified employee meeting service. Deployment requires owner approval.
export {staffMeetingsApi} from "./staff-meetings";


/** Authenticated, account-scoped internal comment history. No direct client Firestore writes. */
export const crmAccountComments=onRequest({cors:true,region:"us-central1"},async(request,response)=>{
 response.set("Cache-Control","no-store");
 if(request.method!=="POST"){json(response,405,{ok:false,message:"POST required."});return;}
 const header=request.headers.authorization??"";
 const token=header.startsWith("Bearer ")?header.slice(7).trim():"";
 if(!token){json(response,401,{ok:false,message:"Sign in first."});return;}
 let actor="";
 try{actor=(await getAuth().verifyIdToken(token,true)).uid;}
 catch{json(response,401,{ok:false,message:"Session expired."});return;}
 try{json(response,200,{ok:true,...await accountComments(actor,request.body)});}
 catch(error){
  if(error instanceof CrmCommentError){json(response,error.status,{ok:false,message:error.message});return;}
  console.error("crmAccountComments failed",error);
  json(response,503,{ok:false,message:"Comment request unconfirmed. Retry with the same draft."});
 }
});
