function safeQuestion(question, language = "Bilingual") {
  return {
    id: question.id,
    textHindi: language === "English" ? "" : question.textHindi,
    textEnglish: language === "Hindi" ? "" : question.textEnglish,
    imageUrl: question.imageUrl,
    options: [...question.options].sort((a, b) => a.label.localeCompare(b.label)).map(option => ({
      label: option.label,
      textHindi: language === "English" ? "" : option.textHindi,
      textEnglish: language === "Hindi" ? "" : option.textEnglish
    }))
  };
}

function safeTest(test) {
  return {
    id: test.id,
    title: test.title,
    description: test.description,
    type: test.type,
    isFree: test.isFree,
    durationMinutes: test.durationMinutes,
    totalMarks: test.totalMarks,
    negativeMarking: test.negativeMarking,
    exam: test.exam ? { id: test.exam.id, slug: test.exam.slug, name: test.exam.name } : undefined,
    questionCount: test.questions?.length
  };
}

module.exports = { safeQuestion, safeTest };
