import type { IntegrationUi } from "../integrationUi";
import { OpenKrittRunDetails } from "./OpenKrittRunDetails";
import { OpenKrittSettings } from "./OpenKrittSettings";

export const openKrittUi: IntegrationUi = {
  id: "open-kritt",
  Settings: OpenKrittSettings,
  RunDetails: OpenKrittRunDetails,
};
