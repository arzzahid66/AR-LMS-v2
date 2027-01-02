"use client";

import { PhotoAvatar, PhotoCard } from "@/components/students/photo-card";
import { removeStudentPhoto, uploadStudentPhoto } from "@/lib/students/actions";
import { studentPhotoUrl } from "@/lib/students/photo";

export function StudentAvatar(props: { studentId: string; name: string; hasPhoto: boolean; size?: "md" | "lg"; version?: number }) {
  const { studentId, ...rest } = props;
  return <PhotoAvatar id={studentId} url={studentPhotoUrl} {...rest} />;
}

export function StudentPhotoCard(props: { studentId: string; name: string; hasPhoto: boolean; canManage: boolean }) {
  const { studentId, ...rest } = props;
  return (
    <PhotoCard
      id={studentId}
      idField="student_id"
      url={studentPhotoUrl}
      labels={{ title: "acd.photo.title", hint: "acd.photo.hint", none: "acd.photo.none", removeAsk: "acd.photo.removeAsk" }}
      uploadAction={uploadStudentPhoto}
      removeAction={removeStudentPhoto}
      {...rest}
    />
  );
}
