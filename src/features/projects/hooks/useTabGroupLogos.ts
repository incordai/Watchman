// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import {
  loadTabGroupLogos,
  TAB_GROUP_LOGOS_CHANGED,
} from "../../workspace/model/tabGroups";

export function useTabGroupLogos(): Record<string, string> {
  const [logos, setLogos] = useState(loadTabGroupLogos);
  useEffect(() => {
    const refresh = () => setLogos(loadTabGroupLogos());
    window.addEventListener(TAB_GROUP_LOGOS_CHANGED, refresh);
    return () => window.removeEventListener(TAB_GROUP_LOGOS_CHANGED, refresh);
  }, []);
  return logos;
}
