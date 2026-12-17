import type { Status } from "@dcd/contracts/browser";
import { createContext, useContext } from "react";
import type { Resource } from "./live.tsx";

export const StatusContext = createContext<Resource<Status> | undefined>(undefined);

/** The crew's status, which every screen shares and which the page keeps up to date. */
export function useStatus(): Resource<Status> {
  const status = useContext(StatusContext);
  if (!status) throw new Error("useStatus needs the App around it");
  return status;
}
