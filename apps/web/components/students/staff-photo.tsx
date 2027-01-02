"use client";

import type { ReactNode } from "react";
import { PhotoAvatar, PhotoCard } from "@/components/students/photo-card";
import { removeStaffPhoto, uploadStaffPhoto } from "@/lib/students/actions";
import { staffPhotoUrl } from "@/lib/students/photo";

export function StaffAvatar(props: {
  staffId: string;
  name: string;
  hasPhoto: boolean;
  size?: "md" | "lg";
  version?: number;
  fallback?: ReactNode;
}) {
  const { staffId, ...rest } = props;
  return <PhotoAvatar id={staffId} url={staffPhotoUrl} {...rest} />;
}

/** Staff photo card: office (staff.manage) changes it; view-only and the
 *  person themselves (own profile is read-only) see it with no controls. */
export function StaffPhotoCard(props: { staffId: string; name: string; hasPhoto: boolean; canManage: boolean }) {
  const { staffId, ...rest } = props;
  return (
    <PhotoCard
      id={staffId}
      idField="staff_id"
      url={staffPhotoUrl}
      labels={{ title: "acd.staffPhoto.title", hint: "acd.staffPhoto.hint", none: "acd.staffPhoto.none", removeAsk: "acd.staffPhoto.removeAsk" }}
      uploadAction={uploadStaffPhoto}
      removeAction={removeStaffPhoto}
      {...rest}
    />
  );
}
