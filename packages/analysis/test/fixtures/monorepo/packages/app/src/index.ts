import shared from "shared-dependency";
import { usedAcrossWorkspaces } from "@mono/lib/tools";
import { local } from "~/local";

shared(usedAcrossWorkspaces(), local());
